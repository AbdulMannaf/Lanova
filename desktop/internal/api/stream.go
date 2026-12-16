package api

import (
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"

	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/videostream"
)

// Video streaming (docs/API.md "Video streaming"): videos the browser cannot play are converted
// with ffmpeg while they are watched. Authorized like /content (the session cookie), since a
// <video> element cannot send headers.

func (a *API) streamPath(w http.ResponseWriter, r *http.Request, c *reqCtx) (string, bool) {
	if !need(w, c, auth.PermRead) {
		return "", false
	}
	if strings.HasPrefix(r.PathValue("id"), "t") {
		writeErr(w, http.StatusBadRequest, "invalid", "Restore the video to play it converted.")
		return "", false
	}
	if videostream.Bin() == "" {
		writeErr(w, http.StatusNotImplemented, "not_supported", "This host cannot convert videos (ffmpeg is not installed).")
		return "", false
	}
	p, err := c.sb.Resolve(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return "", false
	}
	return p, true
}

func streamErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, videostream.ErrNoVideo):
		writeErr(w, http.StatusBadRequest, "no_video", "This file has no video that can be converted.")
	case errors.Is(err, videostream.ErrBusy):
		writeErr(w, http.StatusConflict, "too_many_streams", "Too many videos are being converted. Try again when one has finished.")
	case errors.Is(err, videostream.ErrUnavailable):
		writeErr(w, http.StatusNotImplemented, "not_supported", "This host cannot convert videos (ffmpeg is not installed).")
	default:
		fail(w, err)
	}
}

// streamInfo: the length and codecs of a video, for the player's seek bar.
func (a *API) streamInfo(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	p, ok := a.streamPath(w, r, c)
	if !ok {
		return
	}
	in, err := videostream.Probe(r.Context(), p)
	if err != nil {
		streamErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, in)
}

// stream: the video from ?start= seconds as fragmented MP4, produced while it is sent.
func (a *API) stream(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	p, ok := a.streamPath(w, r, c)
	if !ok {
		return
	}
	start, _ := strconv.ParseFloat(r.URL.Query().Get("start"), 64)
	if start < 0 || start != start {
		start = 0
	}
	in, err := videostream.Probe(r.Context(), p)
	if err != nil {
		streamErr(w, err)
		return
	}
	started := false
	err = videostream.Stream(r.Context(), p, start, in, w, func() {
		started = true
		h := w.Header()
		h.Set("Content-Type", "video/mp4")
		h.Set("Cache-Control", "no-store")
		h.Set("Accept-Ranges", "none")
		w.WriteHeader(http.StatusOK)
	})
	if err != nil {
		if !started {
			streamErr(w, err)
			return
		}
		slog.Warn("video conversion stopped", "err", err)
	}
}
