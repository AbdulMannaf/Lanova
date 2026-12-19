// Package api implements the REST contract in docs/API.md on the real host.
// Every route except /health and /auth/login requires a session; every file
// route checks the user's permissions and accessible locations (sandbox).
package api

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/db"
	"lanova/desktop/internal/dups"
	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
	"lanova/desktop/internal/hostpower"
	"lanova/desktop/internal/netinfo"
	"lanova/desktop/internal/reveal"
	"lanova/desktop/internal/server"
	"lanova/desktop/internal/sysinfo"
	"lanova/desktop/internal/thumbs"
	"lanova/desktop/internal/version"
	"lanova/desktop/internal/webui"
)

// Deps are the application services the API needs.
type Deps struct {
	Status   func() server.Status
	Auth     *auth.Service
	Activity *activity.Recorder
	DB       *db.DB
	Trash    *files.Trash
	// MaxUploadBytes returns the per-file upload limit (0 = unlimited).
	MaxUploadBytes func() int64
	// AppName returns the display name set in the desktop app ("" = product name).
	AppName func() string
	// WebTheme returns the configured default web interface theme.
	WebTheme func() string
	// ThumbDir caches generated thumbnails ("" = no disk cache).
	ThumbDir string
	// AllowRemoteShutdown returns the host setting allowRemoteShutdown.
	AllowRemoteShutdown func() bool
	// Power powers off the host; nil = the operating system's commands.
	Power hostpower.Runner
}

type API struct {
	Deps
	events   *events
	live     *live
	dups     *dups.Manager
	tasks    *taskRunner
	uploads  *uploadStore
	thumbs   *thumbs.Generator
	shutdown *shutdownCtl
	sizes    *sizeCache
}

// Handler is the /api handler plus lifecycle hooks for the web server.
type Handler struct {
	http.Handler
	api *API
}

// Shutdown ends live event streams and duplicate scans; call it when the web server stops.
func (h *Handler) Shutdown() {
	h.api.dups.Shutdown()
	h.api.tasks.Shutdown()
	h.api.uploads.Shutdown()
	h.api.events.Shutdown()
}

// thumbCacheBytes caps the thumbnail disk cache.
const thumbCacheBytes = 512 << 20

// New builds the /api handler.
func New(d Deps) *Handler {
	a := &API{Deps: d, events: newEvents(), live: newLive(), dups: dups.NewManager(), tasks: newTaskRunner(), uploads: newUploadStore(), thumbs: thumbs.New(d.ThumbDir, thumbCacheBytes), shutdown: newShutdownCtl(), sizes: newSizeCache()}
	if a.Power == nil {
		a.Power = hostpower.System()
	}
	mux := http.NewServeMux()
	pub := func(pattern string, h http.HandlerFunc) { mux.HandleFunc(pattern, h) }
	priv := func(pattern string, h func(http.ResponseWriter, *http.Request, *reqCtx)) {
		if !strings.HasPrefix(pattern, "GET ") {
			// Anything that may change files makes the saved size maps out of date.
			inner := h
			h = func(w http.ResponseWriter, r *http.Request, c *reqCtx) {
				a.sizes.clear()
				inner(w, r, c)
			}
		}
		mux.Handle(pattern, a.authed(h))
	}

	pub("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "version": version.Version})
	})
	pub("POST /api/auth/login", a.login)
	priv("POST /api/auth/logout", a.logout)
	priv("GET /api/auth/me", a.me)
	priv("PATCH /api/auth/me", a.updateProfile)
	priv("POST /api/auth/password", a.changePassword)
	priv("GET /api/server", a.serverInfo)

	priv("GET /api/folders/{id}/children", a.children)
	priv("GET /api/folders/{id}/path", a.folderPath)
	priv("GET /api/folders/{id}/summary", a.folderSummary)
	priv("GET /api/folders/{id}/sizes", a.folderSizes)
	priv("GET /api/folders/tree", a.folderTree)
	priv("POST /api/folders", a.createFolder)
	priv("GET /api/files/recent", a.recent)
	priv("GET /api/files/starred", a.starred)
	priv("GET /api/files/shared", func(w http.ResponseWriter, r *http.Request, c *reqCtx) { writeJSON(w, 200, []files.Item{}) })
	priv("GET /api/files/download", a.download)
	priv("POST /api/files/delete", a.deleteItems)
	priv("POST /api/files/validate-move", a.validateMove)
	priv("POST /api/files/move", a.move)
	priv("POST /api/files/copy", a.copy)
	priv("POST /api/files/star", a.star)
	priv("POST /api/files/upload", a.upload)
	priv("POST /api/uploads", a.createUploads)
	priv("GET /api/uploads/{id}", a.getUpload)
	priv("PUT /api/uploads/{id}", a.putUploadChunk)
	priv("POST /api/uploads/{id}/complete", a.completeUpload)
	priv("DELETE /api/uploads/{id}", a.cancelUpload)
	priv("POST /api/files/paths", a.hostPaths)
	priv("POST /api/files/resolve-path", a.resolveHostPath)
	priv("GET /api/files/{id}", a.fileByID)
	priv("PATCH /api/files/{id}", a.rename)
	priv("GET /api/files/{id}/content", a.content)
	priv("PUT /api/files/{id}/content", a.saveContent)
	priv("GET /api/files/{id}/type", a.fileType)
	priv("GET /api/files/{id}/archive", a.archiveContents)
	priv("GET /api/files/{id}/thumbnail", a.thumbnail)
	priv("GET /api/files/{id}/stream", a.stream)
	priv("GET /api/files/{id}/stream/info", a.streamInfo)
	priv("POST /api/files/{id}/duplicate", a.duplicate)
	priv("POST /api/files/{id}/reveal", a.revealFile)
	priv("GET /api/files/{id}/link-target", a.linkTarget)
	priv("GET /api/files/{id}/hash", a.fileHash)
	priv("GET /api/search", a.search)

	priv("GET /api/host/shutdown", a.getShutdown)
	priv("POST /api/host/shutdown", a.requestShutdown)
	priv("DELETE /api/host/shutdown", a.cancelShutdown)

	priv("POST /api/tasks", a.startTask)
	priv("GET /api/tasks", a.listTasks)
	priv("GET /api/tasks/{id}", a.getTask)
	priv("POST /api/tasks/{id}/cancel", a.cancelTask)
	priv("DELETE /api/tasks/{id}", a.deleteTask)

	priv("POST /api/duplicates/scans", a.startDuplicateScan)
	priv("GET /api/duplicates/scans", a.duplicateScans)
	priv("GET /api/duplicates/scans/{id}", a.duplicateScan)
	priv("POST /api/duplicates/scans/{id}/{action}", a.controlDuplicateScan)
	priv("DELETE /api/duplicates/scans/{id}", a.deleteDuplicateScan)

	priv("GET /api/trash", a.trashList)
	priv("GET /api/trash/locations", a.trashLocations)
	priv("DELETE /api/trash", a.trashEmpty)
	priv("POST /api/trash/restore", a.trashRestore)
	priv("POST /api/trash/{id}/restore", a.trashRestoreOne)
	priv("GET /api/trash/{id}/children", a.trashChildren)

	priv("GET /api/devices", a.devices)
	priv("GET /api/devices/{id}", a.device)
	priv("POST /api/devices/{id}/{action}", a.deviceAction)
	priv("PATCH /api/devices/{id}", func(w http.ResponseWriter, r *http.Request, c *reqCtx) {
		writeErr(w, http.StatusNotImplemented, "not_implemented", "Access levels are set per user in the Lanova desktop app.")
	})
	priv("GET /api/storage", a.storage)
	priv("GET /api/activity", a.activity)
	priv("GET /api/shares", func(w http.ResponseWriter, r *http.Request, c *reqCtx) { writeJSON(w, 200, []any{}) })
	notYet := func(w http.ResponseWriter, r *http.Request, c *reqCtx) {
		writeErr(w, http.StatusNotImplemented, "not_implemented", "Sharing links are not available yet.")
	}
	priv("POST /api/shares", notYet)
	priv("PATCH /api/shares/{id}", notYet)
	priv("DELETE /api/shares/{id}", notYet)

	priv("GET /api/events", a.eventStream)
	priv("GET /api/activity/mine", a.myActivity)
	priv("POST /api/activity/{id}/undo", a.undoActivity)

	pub("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeErr(w, http.StatusNotFound, "not_found", "Unknown API route: "+r.Method+" "+r.URL.Path)
	})
	return &Handler{Handler: mux, api: a}
}

// ---------- responses ----------

type apiError struct {
	Message string   `json:"message"`
	Code    string   `json:"code,omitempty"`
	Details []string `json:"details,omitempty"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, code, msg string, details ...string) {
	writeJSON(w, status, apiError{Message: msg, Code: code, Details: details})
}

// fail maps an error to a status code and stable error code.
func fail(w http.ResponseWriter, err error) {
	var oe *files.OpError
	var ce *files.ConflictError
	switch {
	case errors.As(err, &ce):
		writeJSON(w, http.StatusConflict, map[string]any{"message": ce.Error(), "code": "conflict", "conflicts": ce.Conflicts})
	case errors.As(err, &oe):
		status := http.StatusBadRequest
		switch oe.Code {
		case "exists":
			status = http.StatusConflict
		case "read_only":
			status = http.StatusForbidden
		case "too_large":
			status = http.StatusRequestEntityTooLarge
		}
		writeErr(w, status, oe.Code, oe.Message)
	case errors.Is(err, fsx.ErrProtected):
		writeErr(w, http.StatusForbidden, "protected", err.Error())
	case errors.Is(err, fsx.ErrOutsideScope):
		writeErr(w, http.StatusForbidden, "outside_scope", err.Error())
	case errors.Is(err, fsx.ErrInvalidID):
		writeErr(w, http.StatusBadRequest, "invalid_id", err.Error())
	case files.IsNotFound(err):
		writeErr(w, http.StatusNotFound, "not_found", files.Describe(err))
	case files.IsPermission(err):
		writeErr(w, http.StatusForbidden, "os_denied", files.Describe(err))
	default:
		slog.Error("request failed", "err", err)
		writeErr(w, http.StatusInternalServerError, "internal", files.Describe(err))
	}
}

func decode(r *http.Request, v any) error {
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20))
	return dec.Decode(v)
}

// ---------- server info ----------

type serverAddress struct {
	Label string `json:"label"`
	URL   string `json:"url"`
	Kind  string `json:"kind"`
}

type currentUser struct {
	Name        string `json:"name"`
	Initials    string `json:"initials"`
	Role        string `json:"role"`
	AccessLevel string `json:"accessLevel"`
}

type serverInfo struct {
	HostName      string          `json:"hostName"`
	Platform      string          `json:"platform"`
	PlatformLabel string          `json:"platformLabel"`
	Status        string          `json:"status"`
	Port          int             `json:"port"`
	Addresses     []serverAddress `json:"addresses"`
	Version       string          `json:"version"`
	StartedAt     string          `json:"startedAt"`
	CurrentUser   currentUser     `json:"currentUser"`
	// AppName is set in the desktop app only; empty means the product name.
	AppName string `json:"appName"`
	// Client: the browser's address and whether it runs on this computer.
	Client clientInfo `json:"client"`
	// WebThemes: the packaged web interface themes and the host default.
	WebThemes webThemes `json:"webThemes"`
	// Shutdown: whether this user may shut the host down, and a pending shutdown.
	Shutdown shutdownInfo `json:"shutdown"`
}

type webThemes struct {
	Available []string `json:"available"`
	Default   string   `json:"default"`
}

type clientInfo struct {
	IP     string `json:"ip"`
	IsHost bool   `json:"isHost"`
	// CanReveal: the client is the host and the host can open its file manager.
	CanReveal bool `json:"canReveal"`
}

func (a *API) serverInfo(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	s := a.Status()
	info := serverInfo{
		HostName: sysinfo.HostName(), Platform: sysinfo.Platform(), PlatformLabel: sysinfo.PlatformLabel(),
		Status: "offline", Port: s.Port, Version: version.Version, Addresses: []serverAddress{},
		CurrentUser: currentUser{Name: c.user.Name(), Initials: initials(c.user.Name()), Role: roleNames(c.user), AccessLevel: c.user.AccessLevel()},
	}
	if a.AppName != nil {
		info.AppName = a.AppName()
	}
	def := webui.Resolve("")
	if a.WebTheme != nil {
		def = webui.Resolve(a.WebTheme())
	}
	info.Shutdown = a.shutdownInfo(c)
	info.WebThemes = webThemes{Available: webui.ThemesFor(def), Default: def}
	if info.WebThemes.Available == nil {
		info.WebThemes.Available = []string{}
	}
	// From the TCP peer address only (never from forgeable headers).
	if ip, err := netip.ParseAddr(c.ip); err == nil {
		ip = ip.Unmap()
		info.Client = clientInfo{IP: ip.String(), IsHost: netinfo.IsHostAddress(ip)}
		info.Client.CanReveal = info.Client.IsHost && reveal.Supported()
	}
	switch s.State {
	case server.Running:
		info.Status = "online"
	case server.Starting:
		info.Status = "starting"
	}
	if s.StartedAt != nil {
		info.StartedAt = s.StartedAt.UTC().Format(time.RFC3339)
	}
	for _, ad := range s.Addresses {
		info.Addresses = append(info.Addresses, toServerAddress(ad))
	}
	writeJSON(w, http.StatusOK, info)
}

func toServerAddress(a netinfo.Address) serverAddress {
	label := "Host computer"
	if a.Kind == "ipv4" {
		label = "Network"
		if a.Interface != "" {
			label = "Network (" + a.Interface + ")"
		}
	}
	return serverAddress{Label: label, URL: a.URL, Kind: a.Kind}
}
