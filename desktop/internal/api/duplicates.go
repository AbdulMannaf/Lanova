package api

import (
	"errors"
	"math"
	"net/http"
	"os"
	"slices"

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
		Empty     *[]string
		MinSize   *float64
	}
	if err := decode(r, &body); err != nil || (body.Mode != "exact" && body.Mode != "visual" && body.Mode != "empty" && body.Mode != "large") {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	var minSize int64
	if body.Mode == "large" {
		const lo, hi = 1 << 20, 1 << 40
		if body.MinSize == nil || *body.MinSize != math.Trunc(*body.MinSize) || *body.MinSize < lo || *body.MinSize > hi {
			writeErr(w, http.StatusBadRequest, "invalid", "Choose a minimum size from 1 MiB to 1 TiB.")
			return
		}
		minSize = int64(*body.MinSize)
	}
	var empty []string
	if body.Mode == "empty" {
		empty = []string{"files", "folders"}
		if body.Empty != nil {
			if len(*body.Empty) == 0 {
				writeErr(w, http.StatusBadRequest, "invalid", "Choose empty files, empty folders or both.")
				return
			}
			empty = nil
			for _, k := range []string{"files", "folders"} {
				if slices.Contains(*body.Empty, k) {
					empty = append(empty, k)
				}
			}
			for _, k := range *body.Empty {
				if k != "files" && k != "folders" {
					writeErr(w, http.StatusBadRequest, "invalid", "Choose empty files, empty folders or both.")
					return
				}
			}
		}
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
	writeJSON(w, http.StatusAccepted, a.dups.Start(c.user.ID, ids, names, body.Mode, empty, minSize, c.sb, dups.Roots(paths)))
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
		if g.Kind == "largeFile" {
			if dg, ok := largeGroup(c, g, stars); ok {
				out = append(out, dg)
			}
			continue
		}
		if g.Kind != "" {
			if dg, ok := emptyGroup(c, g, stars); ok {
				out = append(out, dg)
			}
			continue
		}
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

// emptyGroup keeps the items of an empty scan that still exist, are still
// empty and the user may still see.
func emptyGroup(c *reqCtx, g dups.Group, stars map[string]bool) (duplicateGroup, bool) {
	dg := duplicateGroup{ID: g.ID, Kind: g.Kind, Items: []duplicateItem{}}
	for _, e := range g.Items {
		info, err := os.Lstat(e.Path)
		if err != nil || c.sb.Check(e.Path) != nil {
			continue
		}
		if e.Dir {
			if !info.IsDir() || !dups.StillEmpty(e.Path) {
				continue
			}
		} else if !info.Mode().IsRegular() || info.Size() != 0 {
			continue
		}
		dg.Items = append(dg.Items, duplicateItem{Item: files.NewItem(c.sb, e.Path, info, stars), Similarity: 100})
	}
	return dg, len(dg.Items) > 0
}

// largeGroup keeps the items of a large scan that still exist unchanged and
// the user may still see.
func largeGroup(c *reqCtx, g dups.Group, stars map[string]bool) (duplicateGroup, bool) {
	dg := duplicateGroup{ID: g.ID, Kind: g.Kind, Items: []duplicateItem{}}
	for _, e := range g.Items {
		info, err := os.Lstat(e.Path)
		if err != nil || !info.Mode().IsRegular() || info.Size() != e.Size || !info.ModTime().Equal(e.ModTime) || c.sb.Check(e.Path) != nil {
			continue
		}
		dg.Items = append(dg.Items, duplicateItem{Item: files.NewItem(c.sb, e.Path, info, stars), Similarity: 100})
	}
	return dg, len(dg.Items) > 0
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
