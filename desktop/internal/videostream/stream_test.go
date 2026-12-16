package videostream

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseProbe(t *testing.T) {
	out := `Input #0, matroska,webm, from 'a.mkv':
  Duration: 01:02:03.50, start: 0.000000, bitrate: 2000 kb/s
  Stream #0:0(eng): Video: hevc (Main 10), yuv420p10le(tv), 1920x1080, 23.98 fps
  Stream #0:1(eng): Audio: ac3, 48000 Hz, 5.1(side), fltp, 384 kb/s
  Stream #0:2(eng): Subtitle: subrip`
	in, err := parseProbe(out)
	if err != nil || in.VideoCodec != "hevc" || in.AudioCodec != "ac3" || in.Duration != 3723.5 {
		t.Fatalf("got %+v, %v", in, err)
	}
	if _, err := parseProbe("Stream #0:0: Audio: mp3"); err != ErrNoVideo {
		t.Fatalf("audio only: %v", err)
	}
}

func TestArgs(t *testing.T) {
	copyAll := strings.Join(Args("a.mkv", 0, Info{VideoCodec: "h264", AudioCodec: "aac"}), " ")
	if !strings.Contains(copyAll, "-c:v copy") || !strings.Contains(copyAll, "-c:a copy") || strings.Contains(copyAll, "-ss") {
		t.Fatal(copyAll)
	}
	enc := strings.Join(Args("a.mkv", 61.5, Info{VideoCodec: "hevc", AudioCodec: "ac3"}), " ")
	if !strings.Contains(enc, "-ss 61.500 -i a.mkv") || !strings.Contains(enc, "libx264") || !strings.Contains(enc, "-c:a aac") {
		t.Fatal(enc)
	}
}

// TestStream converts a generated MKV (needs ffmpeg on PATH; skipped otherwise).
func TestStream(t *testing.T) {
	if Bin() == "" {
		t.Skip("ffmpeg not installed")
	}
	src := filepath.Join(t.TempDir(), "clip.mkv")
	gen := exec.Command(Bin(), "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=3:size=320x240:rate=25",
		"-f", "lavfi", "-i", "sine=duration=3", "-c:v", "mpeg4", "-c:a", "libopus", "-shortest", src)
	if out, err := gen.CombinedOutput(); err != nil {
		t.Skipf("cannot make a sample: %v %s", err, out)
	}
	in, err := Probe(context.Background(), src)
	if err != nil || in.VideoCodec != "mpeg4" || in.Duration < 2.9 {
		t.Fatalf("probe %+v %v", in, err)
	}
	var buf bytes.Buffer
	ready := false
	if err := Stream(context.Background(), src, 1, in, &buf, func() { ready = true }); err != nil {
		t.Fatal(err)
	}
	if !ready || buf.Len() < 1000 || !bytes.Contains(buf.Bytes()[:64], []byte("ftyp")) {
		t.Fatalf("ready=%v len=%d", ready, buf.Len())
	}
	_ = os.Remove(src)
}
