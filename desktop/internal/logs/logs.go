// Package logs configures structured, rotating application logs.
// Sensitive values (passwords, tokens, cookies, DSNs) are always redacted.
package logs

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"gopkg.in/natefinch/lumberjack.v2"
	"lanova/desktop/internal/config"
)

// FileName is the active log file inside the log directory.
const FileName = "lanova.log"

var sensitive = []string{"password", "passwd", "secret", "token", "authorization", "cookie", "dsn", "apikey", "api_key"}

// IsSensitive reports whether a log attribute key must be redacted.
func IsSensitive(key string) bool {
	k := strings.ToLower(key)
	for _, s := range sensitive {
		if strings.Contains(k, s) {
			return true
		}
	}
	return false
}

func redact(_ []string, a slog.Attr) slog.Attr {
	if IsSensitive(a.Key) {
		return slog.String(a.Key, "[redacted]")
	}
	return a
}

// Setup writes JSON logs to <logDir>/lanova.log (rotated) and, when console is
// true, human-readable logs to stderr. It returns the closer for the log file.
func Setup(logDir string, cfg config.LoggingConfig, console bool) (*slog.Logger, io.Closer, error) {
	if err := os.MkdirAll(logDir, 0o700); err != nil {
		return nil, nil, err
	}
	rot := &lumberjack.Logger{
		Filename:   filepath.Join(logDir, FileName),
		MaxSize:    cfg.MaxSizeMB,
		MaxBackups: cfg.MaxBackups,
		MaxAge:     cfg.MaxAgeDays,
		Compress:   true,
	}
	level := ParseLevel(cfg.Level)
	var h slog.Handler = slog.NewJSONHandler(rot, &slog.HandlerOptions{Level: level, ReplaceAttr: redact})
	if console {
		h = fanout{h, slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level, ReplaceAttr: redact})}
	}
	l := slog.New(h)
	slog.SetDefault(l)
	return l, rot, nil
}

func ParseLevel(s string) slog.Level {
	switch s {
	case "debug":
		return slog.LevelDebug
	case "warn":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	}
	return slog.LevelInfo
}
