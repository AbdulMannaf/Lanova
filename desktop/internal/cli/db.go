package cli

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"

	"lanova/desktop/internal/app"
	"lanova/desktop/internal/config"
	"lanova/desktop/internal/db"
)

func dbCmd() *cobra.Command {
	c := &cobra.Command{Use: "db", Short: "Database status, backup, restore and migration"}
	c.AddCommand(dbStatusCmd(), dbBackupCmd(), dbRestoreCmd(), dbMigrateToCmd(), dbDriversCmd())
	return c
}

func dbStatusCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "status",
		Short: "Show the database driver, location and schema version",
		RunE: func(cmd *cobra.Command, args []string) error {
			return withApp(func(a *app.App) error {
				cur, latest, err := a.DB.MigrationStatus(cmd.Context())
				if err != nil {
					return err
				}
				fmt.Printf("Driver:   %s (%s)\nLocation: %s\nSchema:   %d (latest %d)\n", a.DB.Info().Name, a.DB.Driver, a.DB.Location, cur, latest)
				return nil
			})
		},
	}
}

func dbDriversCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "drivers",
		Short: "List the supported databases",
		RunE: func(cmd *cobra.Command, args []string) error {
			w := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
			fmt.Fprintln(w, "ID\tNAME\tDEFAULT PORT")
			for _, d := range db.Drivers() {
				port := "-"
				if d.DefaultPort > 0 {
					port = fmt.Sprint(d.DefaultPort)
				}
				fmt.Fprintf(w, "%s\t%s\t%s\n", d.ID, d.Name, port)
			}
			return w.Flush()
		},
	}
}

func dbBackupCmd() *cobra.Command {
	var portable bool
	c := &cobra.Command{
		Use:   "backup [file]",
		Short: "Write a consistent backup of the database (safe while Lanova runs)",
		Long: "Writes a backup of the configured database. On SQLite the default is a\n" +
			"compacted copy of the database file (.db); --portable (the only format for\n" +
			"server databases) writes a gzip'd JSON-lines file that can be restored into\n" +
			"any supported database.",
		Args: cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			return withApp(func(a *app.App) error {
				usePortable := portable || a.DB.Driver != "sqlite"
				var dst string
				if len(args) == 1 {
					dst, _ = filepath.Abs(args[0])
					if a.DB.Driver == "sqlite" && !portable && !strings.EqualFold(filepath.Ext(dst), ".db") {
						usePortable = true // the file name decides
					}
				} else if usePortable {
					dst = filepath.Join(a.BackupsDir(), db.DefaultPortableBackupName(time.Now()))
				} else {
					dst = filepath.Join(a.BackupsDir(), db.DefaultBackupName(time.Now()))
				}
				if usePortable && strings.EqualFold(filepath.Ext(dst), ".db") {
					dst = strings.TrimSuffix(dst, filepath.Ext(dst)) + db.PortableExt
				}
				if err := a.BackupDatabase(cmd.Context(), dst); err != nil {
					return err
				}
				fmt.Println("Backup written to", dst)
				return nil
			})
		},
	}
	c.Flags().BoolVar(&portable, "portable", false, "write the portable format (restorable into any database)")
	return c
}

func dbRestoreCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "restore <file>",
		Short: "Replace the database contents with a backup (Lanova must be stopped)",
		Long: "Restores a portable backup or a Lanova SQLite backup into the configured\n" +
			"database. On SQLite a .db backup replaces the file (the old one is kept);\n" +
			"otherwise every Lanova table is replaced in one transaction after a portable\n" +
			"backup of the current data has been written.",
		Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			store, err := config.Open(config.DefaultPaths())
			if err != nil {
				return err
			}
			if _, err := app.FindInstance(store.Paths()); err == nil {
				return errRunning
			}
			src, _ := filepath.Abs(args[0])
			if store.Get().Database.Driver == "sqlite" && db.IsSQLiteFile(src) {
				prev, err := db.RestoreSQLite(context.Background(), src, store.DatabasePath())
				if err != nil {
					return err
				}
				fmt.Println("Database restored from", src)
				if prev != "" {
					fmt.Println("The previous database was kept as", prev)
				}
				// Opening applies any migrations the backup is missing.
				return withApp(func(a *app.App) error { return nil })
			}
			return withApp(func(a *app.App) error {
				prev, counts, err := a.RestoreDatabase(cmd.Context(), src, nil)
				if err != nil {
					return err
				}
				printCounts(counts)
				fmt.Println("Database restored from", src)
				fmt.Println("The previous data was saved to", prev)
				return nil
			})
		},
	}
}

func dbMigrateToCmd() *cobra.Command {
	var t config.DatabaseConfig
	var force, passwordStdin bool
	c := &cobra.Command{
		Use:   "migrate-to",
		Short: "Copy all data to another database and switch to it (Lanova must be stopped)",
		Long: "Copies every Lanova table from the current database into the target and\n" +
			"switches lanova.json to it. The target schema is created first; the target\n" +
			"must contain no Lanova data unless --force (which empties only the Lanova\n" +
			"tables). The current database is not changed, so you can switch back.\n\n" +
			"Examples:\n" +
			"  lanova db migrate-to --driver postgres --host db.lan --database lanova --user lanova\n" +
			"  lanova db migrate-to --driver sqlserver --dsn \"sqlserver://u:p@host:1433?database=lanova\"\n" +
			"  lanova db migrate-to --driver sqlite            # back to <dataDir>/lanova.db",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			store, err := config.Open(config.DefaultPaths())
			if err != nil {
				return err
			}
			if _, err := app.FindInstance(store.Paths()); err == nil {
				return errRunning
			}
			if info, ok := db.Lookup(t.Driver); ok && info.NeedsServer && t.DSN == "" && t.Password == "" && t.User != "" {
				if passwordStdin || !cmd.Flags().Changed("password") {
					pw, err := passwordFrom("", "Database password for "+t.User+": ")
					if err != nil {
						return err
					}
					t.Password = pw
				}
			}
			return withApp(func(a *app.App) error {
				fmt.Printf("Copying from %s %s …\n", a.DB.Info().Name, a.DB.Location)
				res, err := a.MigrateTo(cmd.Context(), t, force, func(table string, done, total int) {
					if table != "" {
						fmt.Printf("  [%d/%d] %s\n", done+1, total, table)
					}
				})
				if err != nil {
					return err
				}
				printCounts(res.Tables)
				info, _ := db.Lookup(res.Target.Driver)
				fmt.Printf("Done in %s. Lanova now uses %s (%s).\n", res.Duration.Round(time.Millisecond), info.Name, info.Location(res.Target))
				fmt.Println("The previous database was not changed.")
				return nil
			})
		},
	}
	f := c.Flags()
	f.StringVar(&t.Driver, "driver", "", "target database: sqlite | postgres | mysql | mariadb | sqlserver")
	f.StringVar(&t.Host, "host", "", "database server host")
	f.IntVar(&t.Port, "port", 0, "database server port (default: the driver's port)")
	f.StringVar(&t.Database, "database", "", "database name")
	f.StringVar(&t.User, "user", "", "database user")
	f.StringVar(&t.Password, "password", "", "database password (prompted when omitted)")
	f.BoolVar(&passwordStdin, "password-stdin", false, "read the password from standard input")
	f.StringVar(&t.Params, "params", "", "extra driver options as a URL query, e.g. sslmode=require")
	f.StringVar(&t.DSN, "dsn", "", "full connection string (instead of host/port/database/user/password)")
	f.StringVar(&t.Path, "path", "", "SQLite file (default <dataDir>/lanova.db)")
	f.BoolVar(&force, "force", false, "empty the Lanova tables in the target first")
	_ = c.MarkFlagRequired("driver")
	return c
}

func printCounts(counts []db.TableCount) {
	w := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
	fmt.Fprintln(w, "TABLE\tROWS")
	for _, c := range counts {
		fmt.Fprintf(w, "%s\t%d\n", c.Name, c.Rows)
	}
	_ = w.Flush()
}
