//go:build windows

package thumbs

import (
	"context"
	"errors"
	"image"
	"os/exec"
	"runtime"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Windows Shell thumbnails (IShellItemImageFactory) give previews for videos, PDFs, Office
// documents, audio cover art and anything else with an installed thumbnail handler.

var (
	shell32 = windows.NewLazySystemDLL("shell32.dll")
	gdi32   = windows.NewLazySystemDLL("gdi32.dll")
	user32  = windows.NewLazySystemDLL("user32.dll")

	procSHCreateItemFromParsingName = shell32.NewProc("SHCreateItemFromParsingName")
	procGetObjectW                  = gdi32.NewProc("GetObjectW")
	procGetDIBits                   = gdi32.NewProc("GetDIBits")
	procDeleteObject                = gdi32.NewProc("DeleteObject")
	procGetDC                       = user32.NewProc("GetDC")
	procReleaseDC                   = user32.NewProc("ReleaseDC")

	iidShellItemImageFactory = windows.GUID{Data1: 0xbcc18b79, Data2: 0xba16, Data3: 0x442f, Data4: [8]byte{0x80, 0xc4, 0x8a, 0x59, 0xc3, 0x0c, 0x46, 0x3b}}
)

const (
	siigbfBiggerSizeOK  = 0x01
	siigbfThumbnailOnly = 0x08
	shellWorkers        = 2
)

type shellJob struct {
	path string
	edge int
	res  chan shellResult
}

type shellResult struct {
	img image.Image
	err error
}

var (
	shellOnce sync.Once
	shellJobs chan shellJob
)

// osThumbnail asks the Windows Shell for a thumbnail, on worker threads that own COM.
func osThumbnail(ctx context.Context, path string, edge int) (image.Image, error) {
	if runtime.GOARCH != "amd64" && runtime.GOARCH != "arm64" {
		return nil, ErrNoPreview // SIZE is passed by value as one register below
	}
	shellOnce.Do(func() {
		shellJobs = make(chan shellJob)
		for i := 0; i < shellWorkers; i++ {
			go shellWorker()
		}
	})
	job := shellJob{path: path, edge: edge, res: make(chan shellResult, 1)}
	select {
	case shellJobs <- job:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	select {
	case r := <-job.res:
		return r.img, r.err
	case <-ctx.Done(): // the worker finishes on its own; its result is dropped
		return nil, ctx.Err()
	}
}

func shellWorker() {
	runtime.LockOSThread()
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err != nil {
		for j := range shellJobs {
			j.res <- shellResult{err: err}
		}
		return
	}
	for j := range shellJobs {
		img, err := shellImage(j.path, j.edge)
		j.res <- shellResult{img, err}
	}
}

func shellImage(path string, edge int) (img image.Image, err error) {
	defer func() {
		if p := recover(); p != nil {
			img, err = nil, ErrNoPreview
		}
	}()
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	var factory *comObject
	hr, _, _ := procSHCreateItemFromParsingName.Call(uintptr(unsafe.Pointer(p)), 0,
		uintptr(unsafe.Pointer(&iidShellItemImageFactory)), uintptr(unsafe.Pointer(&factory)))
	if int32(hr) < 0 || factory == nil {
		return nil, ErrNoPreview
	}
	defer factory.release()

	size := uintptr(uint32(edge)) | uintptr(uint32(edge))<<32 // SIZE{cx, cy}
	var hbm windows.Handle
	// IShellItemImageFactory::GetImage is vtable slot 3 (after IUnknown).
	hr, _, _ = syscall.SyscallN(factory.method(3), uintptr(unsafe.Pointer(factory)), size,
		siigbfThumbnailOnly|siigbfBiggerSizeOK, uintptr(unsafe.Pointer(&hbm)))
	if int32(hr) < 0 || hbm == 0 {
		return nil, ErrNoPreview
	}
	defer procDeleteObject.Call(uintptr(hbm))
	return hbitmapToImage(hbm)
}

// comObject is a COM interface pointer: its first field points at the method table.
type comObject struct{ lpVtbl *[4]uintptr }

func (o *comObject) method(i int) uintptr { return o.lpVtbl[i] }
func (o *comObject) release()             { syscall.SyscallN(o.lpVtbl[2], uintptr(unsafe.Pointer(o))) }

type bitmap struct {
	Type       int32
	Width      int32
	Height     int32
	WidthBytes int32
	Planes     uint16
	BitsPixel  uint16
	Bits       uintptr
}

type bitmapInfoHeader struct {
	Size          uint32
	Width         int32
	Height        int32
	Planes        uint16
	BitCount      uint16
	Compression   uint32
	SizeImage     uint32
	XPelsPerMeter int32
	YPelsPerMeter int32
	ClrUsed       uint32
	ClrImportant  uint32
}

func hbitmapToImage(hbm windows.Handle) (image.Image, error) {
	var bm bitmap
	if r, _, _ := procGetObjectW.Call(uintptr(hbm), unsafe.Sizeof(bm), uintptr(unsafe.Pointer(&bm))); r == 0 {
		return nil, errors.New("GetObject failed")
	}
	w, h := int(bm.Width), int(bm.Height)
	if h < 0 {
		h = -h
	}
	if w <= 0 || h <= 0 || w > 8192 || h > 8192 {
		return nil, ErrNoPreview
	}
	// Room for the header plus three colour masks, which GetDIBits may write.
	var info struct {
		hdr   bitmapInfoHeader
		masks [4]uint32
	}
	info.hdr = bitmapInfoHeader{Size: uint32(unsafe.Sizeof(info.hdr)), Width: int32(w), Height: -int32(h), Planes: 1, BitCount: 32}
	px := make([]byte, w*h*4)
	dc, _, _ := procGetDC.Call(0)
	if dc == 0 {
		return nil, errors.New("GetDC failed")
	}
	lines, _, _ := procGetDIBits.Call(dc, uintptr(hbm), 0, uintptr(h), uintptr(unsafe.Pointer(&px[0])), uintptr(unsafe.Pointer(&info)), 0)
	procReleaseDC.Call(0, dc)
	if int(lines) != h {
		return nil, errors.New("GetDIBits failed")
	}
	// BGRA (premultiplied when there is alpha); many thumbnails leave alpha at 0, meaning opaque.
	opaque := true
	for i := 3; i < len(px); i += 4 {
		if px[i] != 0 {
			opaque = false
			break
		}
	}
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for i := 0; i < len(px); i += 4 {
		a := px[i+3]
		if opaque {
			a = 255
		}
		img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = px[i+2], px[i+1], px[i], a
	}
	return img, nil
}

func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
}
