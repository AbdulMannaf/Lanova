package api_test

import (
	"context"
	"strings"
	"testing"

	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/fsx"
)

func TestProfileAndPassword(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	other := e.login("alice", "pw-alice") // a second device
	if res := c.do("PATCH", "/api/auth/me", map[string]string{"displayName": "Alice Kumar"}); res.Code != 200 || !strings.Contains(res.Body.String(), `"displayName":"Alice Kumar"`) {
		t.Fatalf("profile: %d %s", res.Code, res.Body.String())
	}
	if res := c.do("POST", "/api/auth/password", map[string]string{"currentPassword": "wrong", "newPassword": "x"}); res.Code != 400 || !strings.Contains(res.Body.String(), "wrong_password") {
		t.Fatalf("wrong current password accepted: %d", res.Code)
	}
	if res := c.do("POST", "/api/auth/password", map[string]string{"currentPassword": "pw-alice", "newPassword": "new-pw"}); res.Code != 204 {
		t.Fatalf("change password: %d %s", res.Code, res.Body.String())
	}
	if res := c.do("GET", "/api/auth/me", nil); res.Code != 200 {
		t.Fatal("current session must stay signed in")
	}
	if res := other.do("GET", "/api/auth/me", nil); res.Code != 401 {
		t.Fatal("other sessions must be signed out after a password change")
	}
	e.login("alice", "new-pw")
}

func TestSaveUserAllPermissionsAndLocations(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	id, err := e.auth.SaveUser(ctx, 0, auth.UserInput{Username: "carol", Password: "pw-carol", Enabled: true, AllPermissions: true,
		Scopes: []auth.Scope{{Kind: "path", Path: e.root}, {Kind: "path", Path: e.other}, {Kind: "path", Path: e.root}}})
	if err != nil {
		t.Fatal(err)
	}
	u, _ := e.auth.GetUser(ctx, id)
	if !u.Can(auth.PermDeletePermanent) || len(u.Scopes) != 2 {
		t.Fatalf("all permissions / deduplicated locations: can=%v scopes=%v", u.Can(auth.PermDeletePermanent), u.Scopes)
	}
	c := e.login("carol", "pw-carol")
	if roots := items(t, c.do("GET", "/api/folders/root/children", nil)); len(roots) != 2 {
		t.Fatalf("two folders expected, got %s", names(roots))
	}
	// Edit: drop permissions and one folder; password unchanged.
	if _, err := e.auth.SaveUser(ctx, id, auth.UserInput{Username: "carol", Enabled: true, Scopes: []auth.Scope{{Kind: "path", Path: e.root}}}); err != nil {
		t.Fatal(err)
	}
	c = e.login("carol", "pw-carol")
	if res := c.do("GET", "/api/folders/"+fsx.EncodeID(e.other)+"/children", nil); res.Code != 403 {
		t.Fatalf("removed folder still accessible: %d", res.Code)
	}
	if res := c.do("GET", "/api/folders/root/children", nil); res.Code != 403 {
		t.Fatalf("user without permissions can browse: %d", res.Code)
	}
	if _, err := e.auth.SaveUser(ctx, 0, auth.UserInput{Username: "carol", Password: "x"}); err != auth.ErrExists {
		t.Fatalf("duplicate username: %v", err)
	}
	// Root can't be disabled and keeps all drives.
	us, _ := e.auth.ListUsers(ctx)
	if _, err := e.auth.SaveUser(ctx, us[0].ID, auth.UserInput{Username: "root", Enabled: false}); err != nil {
		t.Fatal(err)
	}
	r, _ := e.auth.GetUser(ctx, us[0].ID)
	if !r.Enabled || !r.AllAccess() {
		t.Fatal("root must stay enabled with every drive")
	}
}

func TestRolesAndLabels(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	id, err := e.auth.SaveRole(ctx, 0, auth.RoleInput{Name: "Uploader", Permissions: []string{auth.PermBrowse, auth.PermUpload}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.auth.SaveRole(ctx, 0, auth.RoleInput{Name: "Bad", Permissions: []string{"files.nope"}}); err == nil {
		t.Fatal("unknown permission accepted")
	}
	if err := e.auth.SetPermissionLabel(ctx, auth.PermUpload, "Send files"); err != nil {
		t.Fatal(err)
	}
	labels, _ := e.auth.PermissionLabels(ctx)
	found := false
	for _, l := range labels {
		found = found || (l.ID == auth.PermUpload && l.Name == "Send files")
	}
	if !found {
		t.Fatal("custom permission label not stored")
	}
	roles, _ := e.auth.ListRoles(ctx)
	for _, r := range roles {
		if r.Builtin && e.auth.DeleteRole(ctx, r.ID) != auth.ErrBuiltinRole {
			t.Fatal("built-in role deleted")
		}
	}
	if err := e.auth.DeleteRole(ctx, id); err != nil {
		t.Fatal(err)
	}
}

func TestServerInfoClient(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice") // test client is 192.168.1.50, not this machine
	res := c.do("GET", "/api/server", nil)
	if !strings.Contains(res.Body.String(), `"client":{"ip":"192.168.1.50","isHost":false,"canReveal":false}`) {
		t.Fatalf("remote client: %s", res.Body.String())
	}
	c.ip = "127.0.0.1"
	if res := c.do("GET", "/api/server", nil); !strings.Contains(res.Body.String(), `"isHost":true`) {
		t.Fatalf("loopback client must be the host: %s", res.Body.String())
	}
}
