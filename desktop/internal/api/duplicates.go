package api

import (
	"errors"
	"net/http"
	"os"

	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/dups"
	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

// Duplicate scans (docs/API.md "Duplicate scans"). The scans only read; the UI
// deletes reviewed files through POST /files/delete.

type duplicateItem struct {
	files.Item
	Similarity int  `json:"similarity"`
	Width      *int `json:"width"`
	Height     *int `json:"height"`
	ExactSet   *int `json:"exactSet"`
}

type duplicateGroup struct {
	ID    string          `json:"id"`
	Kind  string          `json:"kind"`
	Items []duplicateItem `json:"items"`
}

func dupFail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, dups.ErrNotFound):
		writeErr(w, http.StatusNotFound, "not_found", "This scan no longer exists.")
	case errors.Is(err, dups.ErrState):
		writeErr(w, http.StatusConflict, "invalid_state", "The scan cannot do that now.")
	default:
		fail(w, err)
	}
}

func (a *API) startDuplicateScan(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermRead) {
		return
	}
	var body struct {
		FolderID  string
		FolderIDs []string
		Mode      string
	}
	if err := decode(r, &body); err != nil || (body.Mode != "exact" && body.Mode != "visual") {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	if len(body.FolderIDs) == 0 && body.FolderID != "" {
		body.FolderIDs = []string{body.FolderID} // older clients
	}
	if len(body.FolderIDs) == 0 || len(body.FolderIDs) > 20 {
		writeErr(w, http.StatusBadRequest, "invalid", "Choose 1 to 20 folders or drives to scan.")
		return
	}
	var ids, names, paths []string
	for _, fid := range body.FolderIDs {
		dir, err := resolveFolder(c, fid)
		if err != nil {
			fail(w, err)
			return
		}
		if dir == "" { // every location
			ids, names, paths = []string{fsx.RootID}, []string{""}, c.sb.Roots()
			break
		}
		it, err := files.Stat(c.sb, dir, nil)
		if err != nil {
			fail(w, err)
			return
		}
		if it.Type != "folder" {
			writeErr(w, http.StatusBadRequest, "invalid", "Choose a folder or drive to scan.")
			return
		}
		ids, names, paths = append(ids, it.ID), append(names, it.Name), append(paths, dir)
	}
	writeJSON(w, http.StatusAccepted, a.dups.Start(c.user.ID, ids, names, body.Mode, c.sb, dups.Roots(paths)))
}

func (a *API) duplicateScans(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if need(w, c, auth.PermRead) {
		writeJSON(w, http.StatusOK, a.dups.List(c.user.ID))
	}
}

func (a *API) duplicateScan(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermRead) {
		return
	}
	scan, groups, err := a.dups.Get(c.user.ID, r.PathValue("id"))
	if err != nil {
		dupFail(w, err)
		return
	}
	stars := a.starredSet(r.Context(), c.user.ID)
	opt := func(n int) *int {
		if n == 0 {
			return nil
		}
		return &n
	}
	out := []duplicateGroup{}
	for _, g := range groups {
		// Only what still exists unchanged and the user may still see.
		var keep []dups.Entry
		infos := map[string]os.FileInfo{}
		for _, e := range g.Items {
			info, err := os.Lstat(e.Path)
			if err != nil || !info.Mode().IsRegular() || info.Size() != e.Size || !info.ModTime().Equal(e.ModTime) || c.sb.Check(e.Path) != nil {
				continue
			}
			keep, infos[e.Path] = append(keep, e), info
		}
		if keep = dups.Rematch(keep); len(keep) < 2 {
			continue
		}
		sets := map[int]int{}
		for _, e := range keep {
			sets[e.ExactSet]++
		}
		dg := duplicateGroup{ID: g.ID, Kind: "visual"}
		for i := range keep {
			if sets[keep[i].ExactSet] < 2 {
				keep[i].ExactSet = 0 // its identical twins are gone
			}
			e := keep[i]
			dg.Items = append(dg.Items, duplicateItem{Item: files.NewItem(c.sb, e.Path, infos[e.Path], stars), Similarity: e.Similarity, Width: opt(e.Width), Height: opt(e.Height), ExactSet: opt(e.ExactSet)})
		}
		if dups.AllIdentical(keep) {
			dg.Kind = "exact"
		}
		out = append(out, dg)
	}
	writeJSON(w, http.StatusOK, map[string]any{"scan": scan, "groups": out})
}

func (a *API) controlDuplicateScan(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermRead) {
		return
	}
	s, err := a.dups.Control(c.user.ID, r.PathValue("id"), r.PathValue("action"))
	if err != nil {
		dupFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s)
}

func (a *API) deleteDuplicateScan(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermRead) {
		return
	}
	if err := a.dups.Delete(c.user.ID, r.PathValue("id")); err != nil {
		dupFail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
