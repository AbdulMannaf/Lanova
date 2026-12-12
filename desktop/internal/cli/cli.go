// Package cli implements the `lanova` command line. The GUI build runs the
// desktop window when started without a command; the headless build has no GUI.
package cli

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/spf13/cobra"
	"lanova/desktop/internal/app"
	"lanova/desktop/internal/version"
)

// GUIRunner starts the desktop window. It is nil in headless builds.
type GUIRunner func() error

// Execute runs the CLI and returns the process exit code.
func Execute(gui GUIRunner) int {
	// Cobra's Windows "mousetrap" assumes any program started from Explorer is a
	// CLI tool double-clicked by mistake: it prints a hint to a console the GUI
	// does not have, waits 5 s and calls os.Exit(1). That silently killed every
	// double-clicked GUI launch. Lanova handles Explorer launches itself (the GUI
	// opens its window; the headless build starts the server), so disable it.
	cobra.MousetrapHelpText = ""
	if len(os.Args) > 1 {
		attachConsole() // Windows GUI builds: make CLI output visible in the terminal
	}
	root := &cobra.Command{
		Use:           "lanova",
		Short:         "Lanova: manage this computer's files from browsers on your local network",
		Version:       version.Version,
		SilenceUsage:  true,
		SilenceErrors: true,
		RunE: func(cmd *cobra.Command, args []string) error {
			if gui == nil {
				// Headless build started from Explorer: run the server in this window
				// (instead of printing help into a console that closes immediately).
				if startedByDoubleClick() {
					return runHeadless(cmd, 0, nil, true)
				}
				return cmd.Help()
			}
			return gui()
		},
	}
	// Passed by the sign-in registration (internal/autostart): open the window minimised.
	root.Flags().Bool("minimized", false, "start with the window minimised (used by Start server on boot)")
	_ = root.Flags().MarkHidden("minimized")
	root.SetVersionTemplate("Lanova {{.Version}}\n")
	root.AddCommand(serveCmd(), serverCmd(), configCmd(), dbCmd(), logsCmd(), activityCmd(), usersCmd(), versionCmd())
	if err := root.Execute(); err != nil {
		fmt.Fprintln(os.Stderr, "Error:", err)
		if gui == nil && startedByDoubleClick() {
			fmt.Fprint(os.Stderr, "\nPress Enter to close this window.")
			_, _ = fmt.Fscanln(os.Stdin)
		}
		return 1
	}
	return 0
}

func versionCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "version",
		Short: "Show version information",
		Run: func(cmd *cobra.Command, args []string) {
			fmt.Printf("Lanova %s (commit %s, built %s)\n", version.Version, version.Commit, version.Date)
		},
	}
}

// serveCmd runs the web server in the foreground without a GUI until Ctrl+C or SIGTERM.
func serveCmd() *cobra.Command {
	var noBrowser bool
	var port int
	var bind []string
	c := &cobra.Command{
		Use:   "serve",
		Short: "Run the web server in the foreground (no desktop window)",
		RunE: func(cmd *cobra.Command, args []string) error {
			return runHeadless(cmd, port, bind, !noBrowser)
		},
	}
	c.Flags().BoolVar(&noBrowser, "no-browser", false, "do not open the browser after starting")
	c.Flags().IntVar(&port, "port", 0, "port for this run (default: configured port)")
	c.Flags().StringSliceVar(&bind, "bind", nil, "IPv4 addresses to listen on for this run (default: configured)")
	return c
}

func runHeadless(cmd *cobra.Command, port int, bind []string, openBrowser bool) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	a, err := app.Open(ctx, app.Options{Mode: app.ModeHeadless, Console: true})
	if err != nil {
		return err
	}
	defer a.Close()
	if err := a.StartControl(); err != nil {
		return err
	}
	a.PortOverride = port
	if cmd.Flags().Changed("bind") {
		a.BindOverride = append([]string{}, bind...)
	}
	if err := a.StartServer(openBrowser); err != nil {
		return err
	}
	st := a.Server.Status()
	printAddresses(st)
	// Keep the printed addresses current: interfaces that connect or disconnect while running.
	watch := newAddressWatch(st)
	a.Server.OnChange(watch.update)
	fmt.Println("\nPress Ctrl+C to stop.")
	<-ctx.Done()
	fmt.Println("\nStopping…")
	return nil
}

// withApp opens the shared configuration and database for a short command.
func withApp(fn func(a *app.App) error) error {
	a, err := app.Open(context.Background(), app.Options{Mode: app.ModeCLI})
	if err != nil {
		return err
	}
	defer a.Close()
	return fn(a)
}

var errRunning = errors.New("stop Lanova before running this command")
