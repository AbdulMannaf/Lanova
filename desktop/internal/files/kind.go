// Package files implements file and folder operations on the real filesystem.
// Every function receives paths that the caller already checked with the
// user's fsx.Sandbox; operations re-check derived paths (targets, children).
package files

import (
	"mime"
	"path/filepath"
	"strings"
)

// Kinds mirror web/indigo/src/utils/files.ts (FileKind).
var extKind = map[string]string{}

func reg(kind, exts string) {
	for _, e := range strings.Fields(exts) {
		extKind[e] = kind
	}
}

func init() {
	reg("pdf", "pdf")
	reg("image", "jpg jpeg png gif webp svg heic bmp avif tiff ico")
	reg("video", "mp4 mov mkv webm avi m4v")
	reg("audio", "mp3 flac wav m4a ogg aac opus")
	reg("text", "txt md log rtf ini cfg conf")
	reg("document", "doc docx odt pages")
	reg("spreadsheet", "xls xlsx ods csv numbers")
	reg("presentation", "ppt pptx odp key")
	reg("archive", "zip rar 7z gz tar bz2 xz iso img tgz")
	reg("code", "ts tsx js jsx json css scss html htm py go kt java c cpp h rs sh ps1 bat yml yaml sql xml php rb swift toml")
}

// Extension returns the lower-case extension without dot ("" if none).
func Extension(name string) string {
	e := filepath.Ext(name)
	if len(e) <= 1 || len(e) == len(name) {
		return ""
	}
	return strings.ToLower(e[1:])
}

// Kind returns the frontend FileKind for a file name.
func Kind(name string, isDir bool) string {
	if isDir {
		return "folder"
	}
	if k, ok := extKind[Extension(name)]; ok {
		return k
	}
	return "unknown"
}

// MimeType guesses the content type from the extension.
func MimeType(name string) string {
	ext := Extension(name)
	if ext == "" {
		return "application/octet-stream"
	}
	if t := mime.TypeByExtension("." + ext); t != "" {
		return t
	}
	switch Kind(name, false) {
	case "text", "code":
		return "text/plain; charset=utf-8"
	}
	return "application/octet-stream"
}
