package cli

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/spf13/cobra"
	"golang.org/x/term"
	"lanova/desktop/internal/app"
	"lanova/desktop/internal/auth"
)

// usersCmd manages users from the host (the desktop GUI gets the same features
// in stage 11). User administration is never available in the web interface.
func usersCmd() *cobra.Command {
	c := &cobra.Command{Use: "users", Short: "Manage users, their roles and accessible folders"}
	var display, password string
	var roles []string
	var allPerms bool
	add := &cobra.Command{
		Use:   "add <username>",
		Short: "Create a user (all permissions by default; no folders until `users scope add`)",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			pw, err := passwordFrom(password, "Password for "+args[0]+": ")
			if err != nil {
				return err
			}
			return withApp(func(a *app.App) error {
				all := allPerms
				if cmd.Flags().Changed("role") && !cmd.Flags().Changed("all-permissions") {
					all = false // explicit roles replace the default "all permissions"
				}
				if _, err := a.Auth.CreateUser(cmd.Context(), args[0], display, pw, roles, all); err != nil {
					return err
				}
				adminLog(a, "User created", args[0])
				fmt.Printf("User %s created. Grant folders with: lanova users scope add %s <folder|all>\n", args[0], args[0])
				return nil
			})
		},
	}
	add.Flags().StringVar(&display, "name", "", "display name")
	add.Flags().StringVar(&password, "password", "", "password (prompted when omitted)")
	add.Flags().StringSliceVar(&roles, "role", nil, "role ids: administrator, editor, viewer (replaces --all-permissions)")
	add.Flags().BoolVar(&allPerms, "all-permissions", true, "grant every permission (default for new users)")

	var newPw string
	passwd := &cobra.Command{
		Use:   "passwd <username>",
		Short: "Change a password (signs the user out everywhere)",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			pw, err := passwordFrom(newPw, "New password for "+args[0]+": ")
			if err != nil {
				return err
			}
			return withApp(func(a *app.App) error {
				if err := a.Auth.SetPassword(cmd.Context(), args[0], pw); err != nil {
					return err
				}
				adminLog(a, "Password changed", args[0])
				fmt.Println("Password changed.")
				return nil
			})
		},
	}
	passwd.Flags().StringVar(&newPw, "password", "", "new password (prompted when omitted)")

	simple := func(use, short string, fn func(ctx context.Context, a *app.App, user string) error, done string) *cobra.Command {
		return &cobra.Command{Use: use + " <username>", Short: short, Args: cobra.ExactArgs(1), RunE: func(cmd *cobra.Command, args []string) error {
			return withApp(func(a *app.App) error {
				if err := fn(cmd.Context(), a, args[0]); err != nil {
					return err
				}
				adminLog(a, done, args[0])
				fmt.Println(done + ".")
				return nil
			})
		}}
	}

	rolesCmd := &cobra.Command{
		Use:   "roles <username> <role>[,<role>...]",
		Short: "Replace a user's roles",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			return withApp(func(a *app.App) error {
				if err := a.Auth.SetRoles(cmd.Context(), args[0], strings.Split(args[1], ",")); err != nil {
					return err
				}
				adminLog(a, "Roles changed", args[0])
				fmt.Println("Roles updated.")
				return nil
			})
		},
	}

	scope := &cobra.Command{Use: "scope", Short: "Manage the folders and drives a user can access"}
	scope.AddCommand(
		&cobra.Command{
			Use:   "add <username> <folder|drive|all>",
			Short: "Allow a folder or drive (e.g. D:\\ or /media/usb), or `all` for every drive",
			Args:  cobra.ExactArgs(2),
			RunE: func(cmd *cobra.Command, args []string) error {
				sc := auth.Scope{Kind: "all"}
				if args[1] != "all" {
					p, err := filepath.Abs(args[1])
					if err != nil {
						return err
					}
					if st, err := os.Stat(p); err != nil || !st.IsDir() {
						return fmt.Errorf("%s is not an existing folder", p)
					}
					sc = auth.Scope{Kind: "path", Path: p}
				}
				return withApp(func(a *app.App) error {
					if err := a.Auth.AddScope(cmd.Context(), args[0], sc); err != nil {
						return err
					}
					adminLog(a, "Accessible folder added", args[0])
					fmt.Println("Access granted.")
					return nil
				})
			},
		},
		simple("clear", "Remove every accessible folder of a user", func(ctx context.Context, a *app.App, u string) error { return a.Auth.ClearScopes(ctx, u) }, "Accessible folders cleared"),
	)

	c.AddCommand(
		&cobra.Command{
			Use:   "list",
			Short: "List users",
			RunE: func(cmd *cobra.Command, args []string) error {
				return withApp(func(a *app.App) error {
					us, err := a.Auth.ListUsers(cmd.Context())
					if err != nil {
						return err
					}
					for _, u := range us {
						var rs, sc []string
						for _, r := range u.Roles {
							rs = append(rs, r.Name)
						}
						for _, s := range u.Scopes {
							if s.Kind == "all" {
								sc = append(sc, "all drives")
							} else {
								sc = append(sc, s.Path)
							}
						}
						state := "enabled"
						if !u.Enabled {
							state = "disabled"
						}
						fmt.Printf("%-16s %-20s %-9s roles: %s\n%16s folders: %s\n", u.Username, u.Name(), state, strings.Join(rs, ", "), "", strings.Join(sc, "; "))
					}
					if a.Auth.UsesDefaultPassword(cmd.Context()) {
						fmt.Println("\n! root still uses the default password. Change it: lanova users passwd root")
					}
					return nil
				})
			},
		},
		add, passwd, rolesCmd, scope,
		simple("enable", "Enable a user", func(ctx context.Context, a *app.App, u string) error { return a.Auth.SetEnabled(ctx, u, true) }, "User enabled"),
		simple("disable", "Disable a user and sign them out", func(ctx context.Context, a *app.App, u string) error { return a.Auth.SetEnabled(ctx, u, false) }, "User disabled"),
		simple("delete", "Delete a user", func(ctx context.Context, a *app.App, u string) error { return a.Auth.DeleteUser(ctx, u) }, "User deleted"),
	)
	return c
}

func adminLog(a *app.App, msg, user string) {
	a.Activity.Record(context.Background(), "user.change", "cli", msg, map[string]any{"user": user})
}

// passwordFrom uses the flag value, or prompts without echo on a terminal.
func passwordFrom(flag, prompt string) (string, error) {
	if flag != "" {
		return flag, nil
	}
	fmt.Fprint(os.Stderr, prompt)
	if term.IsTerminal(int(os.Stdin.Fd())) {
		b, err := term.ReadPassword(int(os.Stdin.Fd()))
		fmt.Fprintln(os.Stderr)
		if err != nil {
			return "", err
		}
		if len(b) == 0 {
			return "", errors.New("password cannot be empty")
		}
		return string(b), nil
	}
	line, err := bufio.NewReader(os.Stdin).ReadString('\n')
	line = strings.TrimRight(line, "\r\n")
	if line == "" {
		return "", errors.New("password cannot be empty")
	}
	return line, err
}
