package api

import (
	"net/http"
	"net/netip"
	"os"

	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/netinfo"
	"lanova/desktop/internal/reveal"
)

// revealItem opens the host's file manager; replaced in tests.
var revealItem = reveal.Reveal

// fromHost: the request comes from this computer (TCP peer address only).
func fromHost(c *reqCtx) bool {
	ip, err := netip.ParseAddr(c.ip)
	return err == nil && netinfo.IsHostAddress(ip.Unmap())
}

// revealFile serves POST /files/{id}/reveal ("Show in file manager").
func (a *API) revealFile(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	p, err := c.sb.Resolve(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	if p == "" {
		writeErr(w, http.StatusBadRequest, "invalid_id", "Choose a file or folder.")
		return
	}
	info, err := os.Stat(p)
	if err != nil {
		fail(w, err)
		return
	}
	if !fromHost(c) {
		writeErr(w, http.StatusForbidden, "not_host", "Items can be shown in the file manager only on the host computer.")
		return
	}
	if !reveal.Supported() {
		writeErr(w, http.StatusBadRequest, "unsupported", "This host cannot open a file manager.")
		return
	}
	if err := revealItem(p, info.IsDir()); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal", "The file manager could not be opened: "+err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// trashLocations serves GET /trash/locations: the host folders holding this
// user's trashed items (app-managed trash, ADR-16).
func (a *API) trashLocations(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	paths, err := a.Trash.Locations(r.Context(), a.trashOwner(c), func(original string) bool { return c.sb.Check(original) == nil })
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"paths": paths})
}
