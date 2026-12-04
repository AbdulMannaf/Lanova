package cli

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/spf13/cobra"
	"lanova/desktop/internal/app"
	"lanova/desktop/internal/config"
	"lanova/desktop/internal/logs"
)

func logsCmd() *cobra.Command {
	var n int
	var follow bool
	c := &cobra.Command{
		Use:   "logs",
		Short: "Show the application log",
		RunE: func(cmd *cobra.Command, args []string) error {
			store, err := config.Open(config.DefaultPaths())
			if err != nil {
				return err
			}
			return tail(filepath.Join(store.Paths().LogDir, logs.FileName), n, follow)
		},
	}
	c.Flags().IntVarP(&n, "lines", "n", 50, "number of lines to show")
	c.Flags().BoolVarP(&follow, "follow", "f", false, "keep printing new lines")
	return c
}

func tail(path string, n int, follow bool) error {
	f, err := os.Open(path)
	if err != nil {
		return fmt.Errorf("no log file yet at %s", path)
	}
	defer f.Close()
	var lines []string
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		lines = append(lines, sc.Text())
		if len(lines) > n {
			lines = lines[1:]
		}
	}
	for _, l := range lines {
		fmt.Println(l)
	}
	if !follow {
		return nil
	}
	r := bufio.NewReader(f)
	for {
		line, err := r.ReadString('\n')
		if len(line) > 0 {
			fmt.Print(line)
		}
		if err == io.EOF {
			time.Sleep(500 * time.Millisecond)
			continue
		} else if err != nil {
			return err
		}
	}
}

func activityCmd() *cobra.Command {
	var n int
	var asJSON bool
	c := &cobra.Command{
		Use:   "activity",
		Short: "Show recent activity history",
		RunE: func(cmd *cobra.Command, args []string) error {
			return withApp(func(a *app.App) error {
				list, err := a.Activity.List(cmd.Context(), n)
				if err != nil {
					return err
				}
				if asJSON {
					return json.NewEncoder(os.Stdout).Encode(list)
				}
				for _, e := range list {
					fmt.Printf("%s  %-16s %s\n", e.At.Local().Format("2006-01-02 15:04:05"), e.Type, e.Message)
				}
				return nil
			})
		},
	}
	c.Flags().IntVarP(&n, "lines", "n", 30, "number of entries")
	c.Flags().BoolVar(&asJSON, "json", false, "print JSON")
	return c
}
