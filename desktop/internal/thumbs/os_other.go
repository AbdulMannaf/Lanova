//go:build !windows

package thumbs

import (
	"context"
	"image"
	"os/exec"
)

// osThumbnail: there is no system thumbnailer used outside Windows; ffmpeg covers videos.
func osThumbnail(context.Context, string, int) (image.Image, error) { return nil, ErrNoPreview }

func hideWindow(*exec.Cmd) {}
