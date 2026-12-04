package cli

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"

	"github.com/spf13/cobra"
	"lanova/desktop/internal/app"
	"lanova/desktop/internal/config"
	"lanova/desktop/internal/logs"
)

func configCmd() *cobra.Command {
	c := &cobra.Command{Use: "config", Short: "View and change application settings"}
	c.AddCommand(
		&cobra.Command{
			Use:   "path",
			Short: "Show configuration, data, log and cache locations",
			RunE: func(cmd *cobra.Command, args []string) error {
				return withApp(func(a *app.App) error {
					p := a.Config.Paths()
					fmt.Printf("Config file: %s\nData:        %s\nDatabase:    %s\nLogs:        %s\nCache:       %s\n",
						p.ConfigFile(), p.DataDir, a.Config.DatabasePath(), p.LogDir, p.CacheDir)
					return nil
				})
			},
		},
		&cobra.Command{
			Use:   "list",
			Short: "List every setting with its current value",
			RunE: func(cmd *cobra.Command, args []string) error {
				return withApp(func(a *app.App) error {
					flat := flatten(a.Config.Get())
					keys := make([]string, 0, len(flat))
					for k := range flat {
						keys = append(keys, k)
					}
					sort.Strings(keys)
					for _, k := range keys {
						fmt.Printf("%s = %s\n", k, display(k, flat[k]))
					}
					return nil
				})
			},
		},
		&cobra.Command{
			Use:   "get <key>",
			Short: "Show one setting, e.g. server.port",
			Args:  cobra.ExactArgs(1),
			RunE: func(cmd *cobra.Command, args []string) error {
				return withApp(func(a *app.App) error {
					v, ok := flatten(a.Config.Get())[args[0]]
					if !ok {
						return fmt.Errorf("unknown setting %q (see `lanova config list`)", args[0])
					}
					fmt.Println(display(args[0], v))
					return nil
				})
			},
		},
		&cobra.Command{
			Use:   "set <key> <value>",
			Short: "Change one setting, e.g. `lanova config set server.port 9090`",
			Long:  "Change one setting. Lists use commas: `lanova config set server.bindAddresses 192.168.1.5,10.0.0.2` (empty value = all interfaces).",
			Args:  cobra.ExactArgs(2),
			RunE: func(cmd *cobra.Command, args []string) error {
				return withApp(func(a *app.App) error {
					if _, err := a.Config.Update(func(c *config.Config) { setErr = setKey(c, args[0], args[1]) }); err != nil {
						return err
					}
					if setErr != nil {
						return setErr
					}
					fmt.Printf("%s = %s\n", args[0], display(args[0], flatten(a.Config.Get())[args[0]]))
					if inst, err := app.FindInstance(a.Config.Paths()); err == nil {
						if _, err := app.Control(inst, http.MethodPost, "/config/reload"); err != nil {
							return err
						}
						if strings.HasPrefix(args[0], "server.") {
							fmt.Println("Restart the web server to apply: lanova server restart")
						}
					}
					return nil
				})
			},
		},
	)
	return c
}

var setErr error

// flatten turns the config into dotted keys using its JSON names.
func flatten(c config.Config) map[string]any {
	b, _ := json.Marshal(c)
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	out := map[string]any{}
	var walk func(prefix string, v any)
	walk = func(prefix string, v any) {
		if mm, ok := v.(map[string]any); ok {
			for k, vv := range mm {
				walk(strings.TrimPrefix(prefix+"."+k, "."), vv)
			}
			return
		}
		out[prefix] = v
	}
	walk("", m)
	// omitempty fields still need to be settable
	for _, k := range []string{"database.path", "database.dsn", "database.host", "database.database", "database.user", "database.password", "database.params", "storage.dataDir", "storage.logDir", "storage.cacheDir"} {
		if _, ok := out[k]; !ok {
			out[k] = ""
		}
	}
	return out
}

func display(key string, v any) string {
	if logs.IsSensitive(key) && v != "" && v != nil {
		return "[hidden]"
	}
	if v == nil {
		return "[]"
	}
	b, _ := json.Marshal(v)
	return strings.Trim(string(b), `"`)
}

// setKey updates one dotted key through a JSON round trip, keeping types.
func setKey(c *config.Config, key, raw string) error {
	flat := flatten(*c)
	cur, ok := flat[key]
	if !ok {
		return fmt.Errorf("unknown setting %q (see `lanova config list`)", key)
	}
	var val any
	switch cur.(type) {
	case float64:
		n, err := strconv.Atoi(raw)
		if err != nil {
			return fmt.Errorf("%s must be a whole number", key)
		}
		val = n
	case bool:
		bv, err := strconv.ParseBool(raw)
		if err != nil {
			return fmt.Errorf("%s must be true or false", key)
		}
		val = bv
	case []any, nil:
		list := []string{}
		for _, p := range strings.Split(raw, ",") {
			if p = strings.TrimSpace(p); p != "" {
				list = append(list, p)
			}
		}
		val = list
	default:
		val = raw
	}
	b, _ := json.Marshal(*c)
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	parts := strings.Split(key, ".")
	node := m
	for _, p := range parts[:len(parts)-1] {
		next, ok := node[p].(map[string]any)
		if !ok {
			return errors.New("unknown setting " + key)
		}
		node = next
	}
	node[parts[len(parts)-1]] = val
	b, _ = json.Marshal(m)
	next := config.Default()
	if err := json.Unmarshal(b, &next); err != nil {
		return err
	}
	*c = next
	return nil
}
