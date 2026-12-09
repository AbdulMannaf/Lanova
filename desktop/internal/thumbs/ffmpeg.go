package thumbs

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"os/exec"
	"sync"
	"time"
)

const ffmpegTimeout = 10 * time.Second

var videoExts = map[string]bool{
	".mp4": true, ".m4v": true, ".mkv": true, ".mov": true, ".avi": true, ".webm": true, ".wmv": true,
	".flv": true, ".mpg": true, ".mpeg": true, ".3gp": true, ".ts": true, ".mts": true, ".m2ts": true, ".ogv": true,
}

var audioExts = map[string]bool{
	".mp3": true, ".flac": true, ".m4a": true, ".ogg": true, ".opus": true, ".aac": true, ".wma": true, ".wav": true,
}

// HEIC/HEIF photos: Go has no decoder, and the Windows Shell only has one with the HEIF
// Image Extensions installed; ffmpeg 7.1 and later decode them, tiled iPhone photos included.
var heifExts = map[string]bool{".heic": true, ".heif": true}

var (
	ffmpegOnce sync.Once
	ffmpegPath string
)

// ffmpegBin returns the ffmpeg executable on PATH, looked up once ("" = not installed).
func ffmpegBin() string {
	ffmpegOnce.Do(func() {
		if p, err := exec.LookPath("ffmpeg"); err == nil {
			ffmpegPath = p
		}
	})
	return ffmpegPath
}

// ffmpegThumbnail grabs a video frame (or an audio file's cover art) when ffmpeg is installed.
func ffmpegThumbnail(ctx context.Context, path, ext string, edge int) (image.Image, error) {
	bin := ffmpegBin()
	if bin == "" || (!videoExts[ext] && !audioExts[ext] && !heifExts[ext]) {
		return nil, ErrNoPreview
	}
	scale := fmt.Sprintf("scale=%d:%d:force_original_aspect_ratio=decrease", edge, edge)
	if heifExts[ext] {
		// No -map: ffmpeg's default picks the whole picture of a tiled image, not one tile.
		return runFFmpeg(ctx, bin, "-i", path, "-frames:v", "1", "-vf", scale)
	}
	if audioExts[ext] {
		return runFFmpeg(ctx, bin, "-i", path, "-map", "0:v:0", "-frames:v", "1", "-vf", scale)
	}
	// A few seconds in skips black intro frames; short clips fall back to the first frame.
	img, err := runFFmpeg(ctx, bin, "-ss", "3", "-i", path, "-map", "0:v:0", "-frames:v", "1", "-vf", scale)
	if err != nil && ctx.Err() == nil {
		img, err = runFFmpeg(ctx, bin, "-i", path, "-map", "0:v:0", "-frames:v", "1", "-vf", scale)
	}
	return img, err
}

func runFFmpeg(ctx context.Context, bin string, args ...string) (image.Image, error) {
	ctx, cancel := context.WithTimeout(ctx, ffmpegTimeout)
	defer cancel()
	full := append([]string{"-hide_banner", "-loglevel", "error", "-nostdin"}, args...)
	full = append(full, "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "4", "pipe:1")
	cmd := exec.CommandContext(ctx, bin, full...)
	hideWindow(cmd)
	var out bytes.Buffer
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		return nil, err
	}
	if out.Len() == 0 {
		return nil, errors.New("ffmpeg produced no frame")
	}
	return jpeg.Decode(&out)
}
