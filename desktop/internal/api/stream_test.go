package api_test

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"lanova/desktop/internal/fsx"
	"lanova/desktop/internal/videostream"
)

func TestVideoStream(t *testing.T) {
	if videostream.Bin() == "" {
		t.Skip("ffmpeg not installed")
	}
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	src := filepath.Join(e.root, "clip.mkv")
	gen := exec.Command(videostream.Bin(), "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=2:size=160x120:rate=25",
		"-f", "lavfi", "-i", "sine=duration=2", "-c:v", "mpeg4", "-c:a", "libopus", "-shortest", src)
	if out, err := gen.CombinedOutput(); err != nil {
		t.Skipf("cannot make a sample: %v %s", err, out)
	}
	id := fsx.EncodeID(src)

	res := c.do("GET", "/api/files/"+id+"/stream/info", nil)
	var in videostream.Info
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &in) != nil || in.VideoCodec != "mpeg4" || in.Duration < 1.9 {
		t.Fatalf("info: %d %s", res.Code, res.Body.String())
	}
	res = c.do("GET", "/api/files/"+id+"/stream?start=1", nil)
	if res.Code != 200 || res.Header().Get("Content-Type") != "video/mp4" || !bytes.Contains(res.Body.Bytes()[:64], []byte("ftyp")) {
		t.Fatalf("stream: %d %s", res.Code, res.Header().Get("Content-Type"))
	}

	txt := filepath.Join(e.root, "notes.txt")
	os.WriteFile(txt, []byte("hi"), 0o644)
	if res := c.do("GET", "/api/files/"+fsx.EncodeID(txt)+"/stream/info", nil); res.Code != 400 && res.Code != 404 {
		t.Fatalf("not a video: %d %s", res.Code, res.Body.String())
	}
}
