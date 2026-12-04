package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testPaths(t *testing.T) Paths {
	d := t.TempDir()
	return Paths{ConfigDir: filepath.Join(d, "c"), DataDir: filepath.Join(d, "d"), CacheDir: filepath.Join(d, "k"), LogDir: filepath.Join(d, "l")}
}

func TestDefaultsAreValidAndPersisted(t *testing.T) {
	p := testPaths(t)
	s, err := Open(p)
	if err != nil {
		t.Fatal(err)
	}
	c := s.Get()
	if c.Server.Port != DefaultPort || !c.Server.AutoOpenBrowser || c.Database.Driver != "sqlite" {
		t.Fatalf("unexpected defaults: %+v", c)
	}
	if _, err := os.Stat(p.ConfigFile()); err != nil {
		t.Fatal("config file not created:", err)
	}
}

func TestUpdateRejectsInvalidAndKeepsOld(t *testing.T) {
	s, _ := Open(testPaths(t))
	_, err := s.Update(func(c *Config) {
		c.Server.Port = 70000
		c.Server.BindAddresses = []string{"not-an-ip"}
		c.Tasks.MaxConcurrent = 0
	})
	ve, ok := err.(*ValidationError)
	if !ok || len(ve.Problems) != 3 {
		t.Fatalf("want 3 problems, got %v", err)
	}
	if s.Get().Server.Port != DefaultPort {
		t.Fatal("invalid update was applied")
	}
}

func TestUpdatePersistsAndReloads(t *testing.T) {
	p := testPaths(t)
	s, _ := Open(p)
	if _, err := s.Update(func(c *Config) { c.Server.Port = 9090; c.Server.BindAddresses = []string{"192.168.1.5"} }); err != nil {
		t.Fatal(err)
	}
	s2, err := Open(p)
	if err != nil {
		t.Fatal(err)
	}
	if got := s2.Get().Server; got.Port != 9090 || len(got.BindAddresses) != 1 {
		t.Fatalf("not persisted: %+v", got)
	}
}

func TestUnknownAndMissingFieldsTolerated(t *testing.T) {
	p := testPaths(t)
	_ = os.MkdirAll(p.ConfigDir, 0o700)
	_ = os.WriteFile(p.ConfigFile(), []byte(`{"server":{"port":9000},"futureSetting":true}`), 0o600)
	s, err := Open(p)
	if err != nil {
		t.Fatal(err)
	}
	if c := s.Get(); c.Server.Port != 9000 || c.Tasks.MaxConcurrent != 2 {
		t.Fatalf("defaults not merged: %+v", c)
	}
}

func TestRelativeDirRejected(t *testing.T) {
	c := Default()
	c.Storage.DataDir = "relative/dir"
	if err := c.Validate(); err == nil || !strings.Contains(err.Error(), "absolute") {
		t.Fatalf("want absolute path error, got %v", err)
	}
}

func TestLegacyDefaultPortUpgraded(t *testing.T) {
	p := testPaths(t)
	_ = os.MkdirAll(p.ConfigDir, 0o700)
	// A pre-1.0 file (no configVersion) with the old automatic default 8080.
	_ = os.WriteFile(p.ConfigFile(), []byte(`{"server":{"port":8080}}`), 0o600)
	s, err := Open(p)
	if err != nil {
		t.Fatal(err)
	}
	if got := s.Get().Server.Port; got != DefaultPort {
		t.Fatalf("legacy default not upgraded: %d", got)
	}
	// A deliberately chosen port is kept, and the upgrade runs only once.
	_ = os.WriteFile(p.ConfigFile(), []byte(`{"server":{"port":9090}}`), 0o600)
	s, _ = Open(p)
	if s.Get().Server.Port != 9090 {
		t.Fatal("custom port changed")
	}
	_ = os.WriteFile(p.ConfigFile(), []byte(`{"configVersion":1,"server":{"port":8080}}`), 0o600)
	s, _ = Open(p)
	if s.Get().Server.Port != 8080 {
		t.Fatal("8080 chosen after the upgrade must be kept")
	}
}

func TestDatabaseDriverValidation(t *testing.T) {
	cases := []struct {
		db   DatabaseConfig
		keys []string
	}{
		{DatabaseConfig{Driver: "sqlite"}, nil},
		{DatabaseConfig{Driver: "postgres", Host: "db", Database: "lanova"}, nil},
		{DatabaseConfig{Driver: "mysql", DSN: "u:p@tcp(db:3306)/lanova"}, nil},
		{DatabaseConfig{Driver: "mariadb", Host: "db", Database: "lanova", Port: 3307}, nil},
		{DatabaseConfig{Driver: "sqlserver", Host: "db", Database: "lanova", Port: 1433}, nil},
		{DatabaseConfig{Driver: "postgres"}, []string{"dbHostRequired", "dbNameRequired"}},
		{DatabaseConfig{Driver: "sqlserver", Host: "db", Database: "x", Port: 70000}, []string{"dbPort"}},
		{DatabaseConfig{Driver: "mongodb"}, []string{"dbDriver"}},
	}
	for _, tc := range cases {
		c := Default()
		c.Database = tc.db
		err := c.Validate()
		var got []string
		if ve, ok := err.(*ValidationError); ok {
			for _, p := range ve.Problems {
				got = append(got, p.Key)
			}
		} else if err != nil {
			t.Fatalf("%+v: unexpected error %v", tc.db, err)
		}
		if strings.Join(got, ",") != strings.Join(tc.keys, ",") {
			t.Errorf("%+v: problems %v, want %v", tc.db, got, tc.keys)
		}
	}
}
