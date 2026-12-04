package cli

import (
	"errors"
	"fmt"
	"net/http"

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
func printAddresses(s server.Status) {
	fmt.Printf("  Status:   %s\n", s.State)
	if s.Error != "" {
		fmt.Printf("  Error:    %s\n", s.Error)
	}
	if s.State != server.Running {
		return
	}
	for _, a := range s.Addresses {
		label := "Local:  "
		if a.Kind == "ipv4" {
			label = "Network:"
		}
		fmt.Printf("  ➜ %s %s/\n", label, a.URL)
	}
	if !s.WebUI {
		fmt.Println("  ! This build has no web interface embedded (build with scripts/build).")
	}
}
