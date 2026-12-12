package cli

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"sync"
	"time"

	"github.com/spf13/cobra"
	"lanova/desktop/internal/app"
	"lanova/desktop/internal/config"
	"lanova/desktop/internal/server"
)

func serverCmd() *cobra.Command {
	c := &cobra.Command{Use: "server", Short: "Control the web server of the running Lanova instance"}
	c.AddCommand(
		&cobra.Command{
			Use:   "status",
			Short: "Show web server status and addresses",
			RunE: func(cmd *cobra.Command, args []string) error {
				inst, err := app.FindInstance(config.DefaultPathsFromConfig())
				if errors.Is(err, app.ErrNotRunning) {
					fmt.Println("Lanova is not running.")
					return nil
				} else if err != nil {
					return err
				}
				st, err := app.Control(inst, http.MethodGet, "/status")
				if err != nil {
					return err
				}
				fmt.Printf("Lanova %s running (process %d, %s mode)\n", inst.Version, inst.PID, inst.Mode)
				printAddresses(st)
				return nil
			},
		},
		&cobra.Command{
			Use:   "start",
			Short: "Start the web server (runs it in the foreground when Lanova is not running)",
			RunE: func(cmd *cobra.Command, args []string) error {
				inst, err := app.FindInstance(config.DefaultPathsFromConfig())
				if errors.Is(err, app.ErrNotRunning) {
					return runHeadless(cmd, 0, nil, true)
				} else if err != nil {
					return err
				}
				return control(inst, "/server/start")
			},
		},
		controlCmd("stop", "Stop the web server", "/server/stop"),
		controlCmd("restart", "Restart the web server with the saved configuration", "/server/restart"),
	)
	return c
}

func controlCmd(use, short, path string) *cobra.Command {
	return &cobra.Command{
		Use:   use,
		Short: short,
		RunE: func(cmd *cobra.Command, args []string) error {
			inst, err := app.FindInstance(config.DefaultPathsFromConfig())
			if err != nil {
				return err
			}
			return control(inst, path)
		},
	}
}

func control(inst *app.Instance, path string) error {
	st, err := app.Control(inst, http.MethodPost, path)
	if err != nil {
		return err
	}
	printAddresses(st)
	return nil
}

// printAddresses prints addresses the way Vite does in host mode.
func printAddresses(s server.Status) { fprintAddresses(os.Stdout, s) }

func fprintAddresses(out io.Writer, s server.Status) {
	fmt.Fprintf(out, "  Status:   %s\n", s.State)
	if s.Error != "" {
		fmt.Fprintf(out, "  Error:    %s\n", s.Error)
	}
	if s.State != server.Running {
		return
	}
	for _, a := range s.Addresses {
		fmt.Fprintf(out, "  ➜ %s %s/\n", addrLabel(a.Kind), a.URL)
	}
	if !s.WebUI {
		fmt.Fprintln(out, "  ! This build has no web interface embedded (build with scripts/build).")
	}
}

// stopHint ends the connection block of the headless console.
const stopHint = "\nPress Ctrl+C to stop."

// addressWatch keeps the console showing where Lanova can be reached while the headless server
// runs. In a terminal a network change clears the screen and prints the connection details again
// (with what changed); when the output is redirected (a log file) the change is appended instead.
type addressWatch struct {
	mu   sync.Mutex
	out  io.Writer
	now  func() time.Time
	seen map[string]bool
	// clear empties the terminal; nil when the output is not a terminal.
	clear func()
}

func newAddressWatch(s server.Status) *addressWatch {
	w := &addressWatch{out: os.Stdout, now: time.Now, seen: map[string]bool{}, clear: terminalClear(os.Stdout)}
	for _, a := range networkAddresses(s) {
		w.seen[a.URL] = true
	}
	return w
}

// networkAddresses lists the reachable addresses of a running server (none when it is stopped).
func networkAddresses(s server.Status) []netAddr {
	if s.State != server.Running {
		return nil
	}
	l := make([]netAddr, 0, len(s.Addresses))
	for _, a := range s.Addresses {
		l = append(l, netAddr{URL: a.URL, Kind: a.Kind, Interface: a.Interface})
	}
	return l
}

type netAddr struct{ URL, Kind, Interface string }

func (w *addressWatch) update(s server.Status) {
	w.mu.Lock()
	defer w.mu.Unlock()
	now := networkAddresses(s)
	cur := map[string]bool{}
	var added []netAddr
	for _, a := range now {
		cur[a.URL] = true
		if !w.seen[a.URL] {
			added = append(added, a)
		}
	}
	var removed []string
	for u := range w.seen {
		if !cur[u] {
			removed = append(removed, u)
		}
	}
	w.seen = cur
	if len(added) == 0 && len(removed) == 0 {
		return
	}
	sort.Strings(removed)
	if w.clear != nil {
		w.clear()
		fprintAddresses(w.out, s)
		fmt.Fprintf(w.out, "\n  Network changed at %s:\n", w.now().Format("15:04:05"))
		for _, a := range added {
			fmt.Fprintf(w.out, "  + %s %s/%s\n", addrLabel(a.Kind), a.URL, ifaceSuffix(a.Interface))
		}
		for _, u := range removed {
			fmt.Fprintf(w.out, "  - Removed:  %s/\n", u)
		}
		fmt.Fprintln(w.out, stopHint)
		return
	}
	fmt.Fprintf(w.out, "\n[%s] Network addresses changed\n", w.now().Format("15:04:05"))
	for _, a := range added {
		fmt.Fprintf(w.out, "  + %s %s/%s\n", addrLabel(a.Kind), a.URL, ifaceSuffix(a.Interface))
	}
	for _, u := range removed {
		fmt.Fprintf(w.out, "  - Removed:  %s/\n", u)
	}
	if len(now) > 0 {
		fmt.Fprintln(w.out, "  Now reachable at:")
		for _, a := range now {
			fmt.Fprintf(w.out, "  ➜ %s %s/\n", addrLabel(a.Kind), a.URL)
		}
	}
}

func addrLabel(kind string) string {
	if kind == "ipv4" {
		return "Network:"
	}
	return "Local:  "
}

func ifaceSuffix(name string) string {
	if name == "" {
		return ""
	}
	return " (" + name + ")"
}
