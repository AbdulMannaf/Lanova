// Package uierr turns Go errors into translatable errors for the desktop GUI.
// The GUI receives a JSON string {key, params, message, problems?}; it shows
// t("desktop.errors."+key, params) when the key exists and message otherwise,
// so no GUI-visible text has to be hardcoded in Go.
package uierr

import (
	"encoding/json"
	"errors"

	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/config"
	"lanova/desktop/internal/db"
	"lanova/desktop/internal/server"
)

// Error is a translatable error.
type Error struct {
	Key      string           `json:"key"`
	Params   map[string]any   `json:"params,omitempty"`
	Message  string           `json:"message"`
	Problems []config.Problem `json:"problems,omitempty"`
}

func (e *Error) Error() string {
	b, _ := json.Marshal(e)
	return string(b)
}

// New creates a translatable error.
func New(key, message string, params map[string]any) error {
	return &Error{Key: key, Message: message, Params: params}
}

// ForUI converts known errors to translatable ones; others keep their English
// message under the generic key.
func ForUI(err error) error {
	if err == nil {
		return nil
	}
	var ue *Error
	if errors.As(err, &ue) {
		return ue
	}
	var ve *config.ValidationError
	if errors.As(err, &ve) {
		return &Error{Key: "config.invalid", Message: err.Error(), Problems: ve.Problems}
	}
	var pe *server.PortInUseError
	if errors.As(err, &pe) {
		return &Error{Key: "server.portInUse", Message: err.Error(), Params: map[string]any{"port": pe.Port}}
	}
	var ie *auth.ErrInvalid
	if errors.As(err, &ie) {
		return &Error{Key: "auth.invalid." + ie.Field, Message: ie.Message}
	}
	for k, target := range map[string]error{"auth.exists": auth.ErrExists, "auth.notFound": auth.ErrNotFound, "auth.rootProtected": auth.ErrRootProtected, "auth.builtinRole": auth.ErrBuiltinRole, "auth.weakPassword": auth.ErrWeakPassword} {
		if errors.Is(err, target) {
			return &Error{Key: k, Message: err.Error()}
		}
	}
	// Database errors (checked in this order; the message keeps the details).
	for _, m := range []struct {
		key    string
		target error
	}{
		{"db.unsupported", db.ErrUnsupportedDriver},
		{"db.connect", db.ErrConnect},
		{"db.notEmpty", db.ErrNotEmpty},
		{"db.versionMismatch", db.ErrVersionMismatch},
		{"db.badBackup", db.ErrBadBackup},
		{"db.verify", db.ErrVerify},
		{"db.sameDatabase", db.ErrSameDatabase},
	} {
		if errors.Is(err, m.target) {
			return &Error{Key: m.key, Message: err.Error()}
		}
	}
	if errors.Is(err, server.ErrAlreadyRunning) {
		return &Error{Key: "server.alreadyRunning", Message: err.Error()}
	}
	return &Error{Key: "generic", Message: err.Error()}
}
