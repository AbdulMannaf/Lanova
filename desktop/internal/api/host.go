package api

import (
	"net"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

// ---------- trash ----------

// trashOwner: administrators (all access) see every user's trash.
func (a *API) trashOwner(c *reqCtx) int64 {
	if c.user.IsRoot {
		return 0
	}
	return c.user.ID
}

func trashItem(e files.Entry) files.Item {
	root := fsx.RootID
	it := files.Item{
		ID: files.TrashID(e.Row), Name: e.Name, Type: "file", Size: e.Size, ParentID: &root,
		ModifiedAt: e.DeletedAt, CreatedAt: e.DeletedAt, IsTrashed: true, TrashedAt: e.DeletedAt, Location: filepath.Dir(e.OriginalPath),
	}
	if e.IsDir {
		it.Type = "folder"
	} else {
		it.Extension = files.Extension(e.Name)
		it.MimeType = files.MimeType(e.Name)
	}
	return it
}

func (a *API) trashList(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	list, err := a.Trash.List(r.Context(), a.trashOwner(c))
	if err != nil {
		fail(w, err)
		return
	}
	out := []files.Item{}
	for _, e := range list {
		if c.sb.Check(e.OriginalPath) == nil {
			out = append(out, trashItem(e))
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *API) trashItem(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	e, err := a.Trash.Get(r.Context(), r.PathValue("id"), a.trashOwner(c))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, trashItem(*e))
}

func (a *API) restoreEntries(r *http.Request, c *reqCtx, ids []string) error {
	for _, id := range ids {
		e, err := a.Trash.Get(r.Context(), id, a.trashOwner(c))
		if err != nil {
			return err
		}
		if err := c.sb.Check(e.OriginalPath); err != nil {
			return err
		}
		if err := fsx.CheckWriteInto(filepath.Dir(e.OriginalPath)); err != nil {
			return err
		}
		p, err := a.Trash.Restore(r.Context(), e)
		if err != nil {
			return err
		}
		a.record(r, c, activity.FileRestore, p, e.IsDir, nil)
	}
	return nil
}

func (a *API) trashRestore(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermRestore) {
		return
	}
	var body idsBody
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	if err := a.restoreEntries(r, c, body.IDs); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"restoredToRoot": 0})
}

func (a *API) trashRestoreOne(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermRestore) {
		return
	}
	if err := a.restoreEntries(r, c, []string{r.PathValue("id")}); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"restoredToRoot": false})
}

func (a *API) trashEmpty(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermDeletePermanent) {
		return
	}
	list, err := a.Trash.List(r.Context(), a.trashOwner(c))
	if err != nil {
		fail(w, err)
		return
	}
	n := 0
	for i := range list {
		if c.sb.Check(list[i].OriginalPath) != nil {
			continue
		}
		if err := a.Trash.Delete(r.Context(), &list[i]); err != nil {
			fail(w, err)
			return
		}
		a.record(r, c, activity.FileDelete, list[i].OriginalPath, list[i].IsDir, nil)
		n++
	}
	writeJSON(w, http.StatusOK, n)
}

// ---------- devices (= signed-in sessions, ADR-13) ----------

type deviceJSON struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Kind             string `json:"kind"`
	OS               string `json:"os"`
	OSFamily         string `json:"osFamily"`
	IPv4             string `json:"ipv4"`
	MacAddress       string `json:"macAddress"`
	Browser          string `json:"browser"`
	Status           string `json:"status"`
	AccessLevel      string `json:"accessLevel"`
	ConnectedAt      string `json:"connectedAt"`
	LastActiveAt     string `json:"lastActiveAt"`
	IsHost           bool   `json:"isHost"`
	IsCurrent        bool   `json:"isCurrent"`
	TransferredBytes int64  `json:"transferredBytes"`
	User             string `json:"user"`
}

func (a *API) deviceList(r *http.Request, c *reqCtx) ([]deviceJSON, error) {
	sessions, err := a.Auth.Sessions(r.Context())
	if err != nil {
		return nil, err
	}
	blocked, _ := a.Auth.BlockedIPs(r.Context())
	levels := map[int64]string{}
	out := []deviceJSON{}
	for _, s := range sessions {
		if !c.user.Can(auth.PermDevicesManage) && s.UserID != c.user.ID {
			continue
		}
		if s.Revoked && !blocked[s.IP] {
			continue
		}
		if _, ok := levels[s.UserID]; !ok {
			if u, err := a.Auth.GetUser(r.Context(), s.UserID); err == nil {
				levels[s.UserID] = u.AccessLevel()
			}
		}
		ua := s.UserAgent
		d := deviceJSON{
			ID: "s" + strconv.FormatInt(s.ID, 10), Browser: describeUA(ua), IPv4: s.IP, AccessLevel: levels[s.UserID],
			ConnectedAt: s.CreatedAt.Format(time.RFC3339), LastActiveAt: s.LastSeenAt.Format(time.RFC3339),
			IsCurrent: s.ID == c.sess.ID, User: s.Username, Kind: "desktop", OSFamily: osFamily(ua),
		}
		d.OS = osLabel(d.OSFamily)
		if strings.Contains(ua, "Mobile") || strings.Contains(ua, "iPhone") {
			d.Kind = "phone"
		} else if strings.Contains(ua, "iPad") || strings.Contains(ua, "Tablet") {
			d.Kind = "tablet"
		}
		if ip := net.ParseIP(s.IP); ip != nil && ip.IsLoopback() {
			d.IsHost = true
		}
		name := s.DisplayName
		if name == "" {
			name = s.Username
		}
		d.Name = name + " · " + d.Browser
		age := time.Since(s.LastSeenAt)
		switch {
		case blocked[s.IP]:
			d.Status = "blocked"
		case age < 6*time.Minute:
			d.Status = "online"
		case age < time.Hour:
			d.Status = "idle"
		default:
			d.Status = "offline"
		}
		out = append(out, d)
	}
	return out, nil
}

func osFamily(ua string) string {
	switch {
	case strings.Contains(ua, "Android"):
		return "android"
	case strings.Contains(ua, "iPhone"), strings.Contains(ua, "iPad"):
		return "ios"
	case strings.Contains(ua, "Windows"):
		return "windows"
	case strings.Contains(ua, "Mac OS X"):
		return "macos"
	}
	return "linux"
}

func osLabel(f string) string {
	return map[string]string{"android": "Android", "ios": "iOS", "windows": "Windows", "macos": "macOS", "linux": "Linux"}[f]
}

func (a *API) devices(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	list, err := a.deviceList(r, c)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (a *API) device(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	list, err := a.deviceList(r, c)
	if err != nil {
		fail(w, err)
		return
	}
	for _, d := range list {
		if d.ID == r.PathValue("id") {
			writeJSON(w, http.StatusOK, d)
			return
		}
	}
	writeErr(w, http.StatusNotFound, "not_found", "Device not found.")
}

func (a *API) deviceAction(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	id, err := strconv.ParseInt(strings.TrimPrefix(r.PathValue("id"), "s"), 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "Invalid device id.")
		return
	}
	sess, err := a.Auth.SessionByID(r.Context(), id)
	if err != nil {
		fail(w, err)
		return
	}
	own := sess.UserID == c.user.ID
	action := r.PathValue("action")
	if !(action == "disconnect" && own) && !need(w, c, auth.PermDevicesManage) {
		return
	}
	if action != "disconnect" && sess.IP == c.ip {
		writeErr(w, http.StatusBadRequest, "self_block", "You cannot block the device you are using.")
		return
	}
	switch action {
	case "disconnect":
		err = a.Auth.RevokeSession(r.Context(), id)
	case "block":
		err = a.Auth.BlockIP(r.Context(), sess.IP)
	case "unblock":
		err = a.Auth.UnblockIP(r.Context(), sess.IP)
	default:
		writeErr(w, http.StatusNotFound, "not_found", "Unknown action.")
		return
	}
	if err != nil {
		fail(w, err)
		return
	}
	a.Activity.RecordEvent(r.Context(), activity.Event{Type: activity.DeviceAction, UserID: c.user.ID, Actor: c.user.Name(), IP: c.ip, Device: c.device(),
		Message: "Device " + action, Details: map[string]any{"action": action, "ip": sess.IP}})
	w.WriteHeader(http.StatusNoContent)
}

// ---------- storage ----------

type volumeJSON struct {
	ID           string  `json:"id"`
	Name         string  `json:"name"`
	MountPath    string  `json:"mountPath"`
	Kind         string  `json:"kind"`
	FileSystem   string  `json:"fileSystem"`
	TotalBytes   uint64  `json:"totalBytes"`
	UsedBytes    uint64  `json:"usedBytes"`
	RootFolderID *string `json:"rootFolderId"`
	Access       string  `json:"access"`
	Note         string  `json:"note,omitempty"`
}

func (a *API) storage(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	var out struct {
		TotalBytes  uint64       `json:"totalBytes"`
		UsedBytes   uint64       `json:"usedBytes"`
		FreeBytes   uint64       `json:"freeBytes"`
		RootLabel   string       `json:"rootLabel"`
		Breakdown   []any        `json:"breakdown"`
		Volumes     []volumeJSON `json:"volumes"`
		FileCount   int          `json:"fileCount"`
		FolderCount int          `json:"folderCount"`
	}
	out.Breakdown = []any{} // per-type usage needs a full scan; computed in a later stage
	out.Volumes = []volumeJSON{}
	roots := c.sb.Roots()
	for _, v := range fsx.Volumes() {
		// The folder the user can open on this volume: the drive itself, or a scope folder on it.
		var open *string
		for _, rt := range roots {
			if vol, ok := fsx.VolumeFor(rt, []fsx.Volume{v}); ok && vol.MountPath == v.MountPath {
				id := fsx.EncodeID(rt)
				open = &id
				break
			}
		}
		if open == nil {
			continue // volumes the user cannot access are not shown
		}
		kind, note := v.Kind, ""
		if kind == "network" {
			kind, note = "internal", "Network drive"
		}
		access := c.user.AccessLevel()
		if v.ReadOnly && access == "read-write" {
			access = "read-only"
		}
		name := v.Label
		if name == "" {
			name = v.MountPath
		} else if len(v.MountPath) == 3 && v.MountPath[1] == ':' {
			name += " (" + v.MountPath[:2] + ")"
		}
		out.Volumes = append(out.Volumes, volumeJSON{
			ID: "v" + fsx.EncodeID(v.MountPath), Name: name, MountPath: v.MountPath, Kind: kind, FileSystem: v.FileSystem,
			TotalBytes: v.TotalBytes, UsedBytes: v.TotalBytes - v.FreeBytes, RootFolderID: open, Access: access, Note: note,
		})
		out.TotalBytes += v.TotalBytes
		out.FreeBytes += v.FreeBytes
	}
	out.UsedBytes = out.TotalBytes - out.FreeBytes
	if len(out.Volumes) == 1 {
		out.RootLabel = out.Volumes[0].Name
	} else {
		out.RootLabel = strconv.Itoa(len(out.Volumes)) + " volumes"
	}
	writeJSON(w, http.StatusOK, out)
}

// ---------- activity ----------

var activityType = map[string]string{
	activity.FileUpload: "upload", activity.FileDownload: "download", activity.FileRename: "rename", activity.FileMove: "move",
	activity.FileCopy: "copy", activity.FileCreate: "create_folder", activity.FileTrash: "delete", activity.FileDelete: "delete",
	activity.FileRestore: "restore", activity.FileEdit: "edit",
}

func (a *API) activity(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	owner := c.user.ID
	if c.user.Can(auth.PermActivityViewAll) {
		owner = 0
	}
	evs, err := a.Activity.ListFileEvents(r.Context(), owner, limit)
	if err != nil {
		fail(w, err)
		return
	}
	type entry struct {
		ID        string `json:"id"`
		Type      string `json:"type"`
		ItemID    string `json:"itemId"`
		ItemName  string `json:"itemName"`
		ItemType  string `json:"itemType"`
		Device    string `json:"device"`
		Timestamp string `json:"timestamp"`
		Details   string `json:"details,omitempty"`
	}
	out := []entry{}
	for _, e := range evs {
		t, ok := activityType[e.Type]
		if !ok || (e.Path != "" && c.sb.Check(e.Path) != nil) {
			continue
		}
		it := entry{ID: strconv.FormatInt(e.ID, 10), Type: t, ItemID: fsx.EncodeID(e.Path), ItemName: filepath.Base(e.Path), ItemType: "file", Timestamp: e.At.UTC().Format(time.RFC3339)}
		if e.IsDir {
			it.ItemType = "folder"
		}
		dev, _ := e.Details["device"].(string)
		it.Device = strings.TrimSpace(e.Actor + " · " + dev)
		out = append(out, it)
	}
	writeJSON(w, http.StatusOK, out)
}
