// Package videostream converts videos the browser cannot play (MKV, HEVC, AVI, WMV …) on the fly
// into fragmented MP4 (H.264 + AAC) with ffmpeg, for docs/API.md "Video streaming". Nothing is
// stored: the output goes straight to the client and stops when the client goes away.
package videostream

import (
	"bufio"
	"context"
	"errors"
	"io"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// MaxStreams is how many conversions may run at once on this host (each one keeps a CPU busy).
const MaxStreams = 3

const probeTimeout = 15 * time.Second

var (
	// ErrUnavailable: ffmpeg is not installed, so this host cannot convert videos.
	ErrUnavailable = errors.New("video conversion is not available")
	// ErrBusy: MaxStreams conversions are already running.
	ErrBusy = errors.New("too many videos are being converted")
	// ErrNoVideo: the file has no video stream ffmpeg can read.
	ErrNoVideo = errors.New("no playable video in this file")
)

var (
	binOnce sync.Once
	binPath string
	slots   = make(chan struct{}, MaxStreams)
)

// Bin returns the ffmpeg executable on PATH ("" = not installed), looked up once.
func Bin() string {
	binOnce.Do(func() {
		if p, err := exec.LookPath("ffmpeg"); err == nil {
			binPath = p
		}
	})
	return binPath
}

// Info describes a video for the player: its length and codecs.
type Info struct {
	Duration   float64 `json:"duration"`
	VideoCodec string  `json:"videoCodec"`
	AudioCodec string  `json:"audioCodec"`
}

var (
	reDuration = regexp.MustCompile(`Duration: (\d+):(\d+):(\d+(?:\.\d+)?)`)
	reVideo    = regexp.MustCompile(`Stream #\S+.*?: Video: (\w+)`)
	reAudio    = regexp.MustCompile(`Stream #\S+.*?: Audio: (\w+)`)
)

// Probe reads the length and codecs of a video ("ffmpeg -i" prints them; no ffprobe needed).
func Probe(ctx context.Context, path string) (Info, error) {
	bin := Bin()
	if bin == "" {
		return Info{}, ErrUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "-hide_banner", "-nostdin", "-i", path)
	hideWindow(cmd)
	out, _ := cmd.CombinedOutput() // exits 1 ("no output file") by design
	return parseProbe(string(out))
}

func parseProbe(s string) (Info, error) {
	var in Info
	m := reVideo.FindStringSubmatch(s)
	if m == nil {
		return in, ErrNoVideo
	}
	in.VideoCodec = m[1]
	if a := reAudio.FindStringSubmatch(s); a != nil {
		in.AudioCodec = a[1]
	}
	if d := reDuration.FindStringSubmatch(s); d != nil {
		h, _ := strconv.ParseFloat(d[1], 64)
		mi, _ := strconv.ParseFloat(d[2], 64)
		sec, _ := strconv.ParseFloat(d[3], 64)
		in.Duration = h*3600 + mi*60 + sec
	}
	return in, nil
}

// Args builds the ffmpeg command line: H.264 video is copied (cheap), anything else is encoded
// fast; audio becomes AAC stereo unless it already is AAC. Output is fragmented MP4 on stdout,
// which a browser plays while it arrives.
func Args(path string, start float64, in Info) []string {
	args := []string{"-hide_banner", "-loglevel", "error", "-nostdin"}
	if start > 0 {
		args = append(args, "-ss", strconv.FormatFloat(start, 'f', 3, 64))
	}
	args = append(args, "-i", path, "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn")
	if in.VideoCodec == "h264" {
		args = append(args, "-c:v", "copy")
	} else {
		args = append(args, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
			"-vf", "scale='min(1920,iw)':-2", "-g", "48")
	}
	if in.AudioCodec == "aac" {
		args = append(args, "-c:a", "copy")
	} else {
		args = append(args, "-c:a", "aac", "-b:a", "160k", "-ac", "2")
	}
	return append(args, "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1")
}

// Stream converts path from start (seconds) into w until the video ends or ctx is cancelled
// (the client went away). It returns ErrBusy at once when MaxStreams conversions are running.
// ready is called right before the first bytes are written, so the caller can send headers.
func Stream(ctx context.Context, path string, start float64, in Info, w io.Writer, ready func()) error {
	bin := Bin()
	if bin == "" {
		return ErrUnavailable
	}
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	default:
		return ErrBusy
	}
	cmd := exec.CommandContext(ctx, bin, Args(path, start, in)...)
	hideWindow(cmd)
	var stderr strings.Builder
	cmd.Stderr = &stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	br := bufio.NewReaderSize(out, 256<<10)
	if _, err := br.Peek(1); err != nil {
		_ = cmd.Wait()
		return errors.New("ffmpeg produced no output: " + strings.TrimSpace(stderr.String()))
	}
	ready()
	_, copyErr := io.Copy(flushWriter{w}, br)
	waitErr := cmd.Wait()
	if ctx.Err() != nil {
		return nil // the client stopped watching or seeked elsewhere
	}
	if copyErr != nil {
		return copyErr
	}
	return waitErr
}

// flushWriter sends every chunk at once, so playback starts before the conversion ends.
type flushWriter struct{ w io.Writer }

func (f flushWriter) Write(p []byte) (int, error) {
	n, err := f.w.Write(p)
	if fl, ok := f.w.(interface{ Flush() }); ok {
		fl.Flush()
	}
	return n, err
}
