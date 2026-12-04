package api

import (
	"crypto/subtle"
	"errors"
	"math"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/fsx"
)

// CookieName holds the session token (HttpOnly, SameSite=Strict).
const CookieName = "lanova_session"

// reqCtx is the authenticated caller of a request.
type reqCtx struct {
	user   *auth.User
	sess   *auth.Session
	token  string
	bearer bool
	ip     string
	sb     *fsx.Sandbox
}

// device describes the caller's browser for activity and Devices.
func (c *reqCtx) device() string { return describeUA(c.sess.UserAgent) }

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// authed wraps a handler: blocked IPs, session (cookie or Bearer), CSRF for
// cookie-authenticated mutations, and the user's sandbox.
func (a *API) authed(h func(http.ResponseWriter, *http.Request, *reqCtx)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ip := clientIP(r)
		if a.Auth.IsBlocked(r.Context(), ip) {
			writeErr(w, http.StatusForbidden, "blocked", "This device has been blocked by the administrator.")
			return
		}
		token, bearer := "", false
		if v, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok {
			token, bearer = strings.TrimSpace(v), true
		} else if ck, err := r.Cookie(CookieName); err == nil {
			token = ck.Value
		}
		sess, user, err := a.Auth.Resolve(r.Context(), token)
		if err != nil {
			if !bearer {
				clearCookie(w)
			}
			writeErr(w, http.StatusUnauthorized, "unauthenticated", "Please sign in.")
			return
		}
		if !bearer && r.Method != http.MethodGet && r.Method != http.MethodHead {
			got := r.Header.Get("X-Lanova-CSRF")
			if subtle.ConstantTimeCompare([]byte(got), []byte(sess.CSRFToken)) != 1 {
				writeErr(w, http.StatusForbidden, "csrf", "The request could not be verified. Reload the page and try again.")
				return
			}
		}
		var roots []string
		for _, s := range user.Scopes {
			if s.Kind == "path" {
				roots = append(roots, s.Path)
			}
		}
		c := &reqCtx{user: user, sess: sess, token: token, bearer: bearer, ip: ip, sb: fsx.NewSandbox(user.AllAccess(), roots)}
		h(w, r, c)
	})
}

// need fails the request with 403 unless the user has the permission.
func need(w http.ResponseWriter, c *reqCtx, perm string) bool {
	if c.user.Can(perm) {
		return true
	}
	writeJSON(w, http.StatusForbidden, map[string]string{"message": "You do not have permission for this action.", "code": "forbidden", "permission": perm})
	return false
}

type authUser struct {
	ID          int64      `json:"id"`
	Username    string     `json:"username"`
	DisplayName string     `json:"displayName"`
	Initials    string     `json:"initials"`
	Roles       []roleRef  `json:"roles"`
	Permissions []string   `json:"permissions"`
	AccessLevel string     `json:"accessLevel"`
	IsRoot      bool       `json:"isRoot"`
	Scopes      []string   `json:"scopes"`
	CreatedAt   *time.Time `json:"createdAt,omitempty"`
}

type roleRef struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

func toAuthUser(u *auth.User) authUser {
	au := authUser{ID: u.ID, Username: u.Username, DisplayName: u.Name(), Initials: initials(u.Name()), Permissions: u.Permissions(),
		AccessLevel: u.AccessLevel(), IsRoot: u.IsRoot, Roles: []roleRef{}, Scopes: []string{}}
	for _, r := range u.Roles {
		au.Roles = append(au.Roles, roleRef{ID: r.ID, Name: r.Name})
	}
	for _, s := range u.Scopes {
		if s.Kind == "all" {
			au.Scopes = append(au.Scopes, "*")
		} else {
			au.Scopes = append(au.Scopes, s.Path)
		}
	}
	return au
}

func (a *API) login(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if a.Auth.IsBlocked(r.Context(), ip) {
		writeErr(w, http.StatusForbidden, "blocked", "This device has been blocked by the administrator.")
		return
	}
	var body struct{ Username, Password string }
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	user, sess, token, err := a.Auth.Login(r.Context(), body.Username, body.Password, ip, r.UserAgent())
	var le *auth.LockedError
	switch {
	case errors.As(err, &le):
		secs := int(math.Ceil(le.RetryAfter.Seconds()))
		w.Header().Set("Retry-After", itoa(secs))
		writeJSON(w, http.StatusTooManyRequests, map[string]any{"message": le.Error(), "code": "locked", "retryAfterSeconds": secs})
		return
	case errors.Is(err, auth.ErrInvalidCredentials):
		a.Activity.RecordEvent(r.Context(), activity.Event{Type: activity.AuthFailed, Actor: body.Username, IP: ip, Device: describeUA(r.UserAgent()), Message: "Failed sign-in"})
		writeErr(w, http.StatusUnauthorized, "invalid_credentials", "Wrong username or password.")
		return
	case err != nil:
		fail(w, err)
		return
	}
	http.SetCookie(w, &http.Cookie{Name: CookieName, Value: token, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode,
		Secure: r.TLS != nil, MaxAge: int(auth.SessionTTL.Seconds())})
	a.Activity.RecordEvent(r.Context(), activity.Event{Type: activity.AuthLogin, UserID: user.ID, Actor: user.Name(), IP: ip, Device: describeUA(r.UserAgent()), Message: "Signed in"})
	writeJSON(w, http.StatusOK, map[string]any{"user": toAuthUser(user), "csrfToken": sess.CSRFToken, "token": bearerOnly(r, token)})
}

// bearerOnly returns the raw token only to non-browser clients that ask for it
// (header X-Lanova-Client: cli); browsers keep it in the HttpOnly cookie.
func bearerOnly(r *http.Request, token string) string {
	if r.Header.Get("X-Lanova-Client") == "cli" {
		return token
	}
	return ""
}

func (a *API) logout(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	_ = a.Auth.Logout(r.Context(), c.token)
	clearCookie(w)
	a.Activity.RecordEvent(r.Context(), activity.Event{Type: activity.AuthLogout, UserID: c.user.ID, Actor: c.user.Name(), IP: c.ip, Device: c.device(), Message: "Signed out"})
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) me(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	writeJSON(w, http.StatusOK, map[string]any{"user": toAuthUser(c.user), "csrfToken": c.sess.CSRFToken})
}

func clearCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{Name: CookieName, Value: "", Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: -1})
}

func initials(name string) string {
	var out []rune
	for _, f := range strings.Fields(name) {
		for _, r := range f {
			if unicode.IsLetter(r) || unicode.IsDigit(r) {
				out = append(out, unicode.ToUpper(r))
				break
			}
		}
		if len(out) == 2 {
			break
		}
	}
	if len(out) == 0 {
		return "?"
	}
	return string(out)
}

func roleNames(u *auth.User) string {
	var n []string
	for _, r := range u.Roles {
		n = append(n, r.Name)
	}
	return strings.Join(n, ", ")
}

func itoa(n int) string { return strconv.Itoa(n) }

// describeUA turns a User-Agent into "Chrome on Windows" style labels.
func describeUA(ua string) string {
	browser, os := "Browser", ""
	switch {
	case strings.Contains(ua, "Edg/"):
		browser = "Edge"
	case strings.Contains(ua, "OPR/"):
		browser = "Opera"
	case strings.Contains(ua, "Firefox/"):
		browser = "Firefox"
	case strings.Contains(ua, "Chrome/"):
		browser = "Chrome"
	case strings.Contains(ua, "Safari/"):
		browser = "Safari"
	}
	switch {
	case strings.Contains(ua, "Android"):
		os = "Android"
	case strings.Contains(ua, "iPhone"), strings.Contains(ua, "iPad"):
		os = "iOS"
	case strings.Contains(ua, "Windows"):
		os = "Windows"
	case strings.Contains(ua, "Mac OS X"):
		os = "macOS"
	case strings.Contains(ua, "Linux"):
		os = "Linux"
	}
	if os == "" {
		return browser
	}
	return browser + " on " + os
}

func (a *API) updateProfile(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	var body struct {
		DisplayName string `json:"displayName"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	if err := a.Auth.UpdateProfile(r.Context(), c.user.ID, body.DisplayName); err != nil {
		var ie *auth.ErrInvalid
		if errors.As(err, &ie) {
			writeErr(w, http.StatusBadRequest, "invalid_"+ie.Field, ie.Message)
			return
		}
		fail(w, err)
		return
	}
	u, err := a.Auth.GetUser(r.Context(), c.user.ID)
	if err != nil {
		fail(w, err)
		return
	}
	a.Activity.RecordEvent(r.Context(), activity.Event{Type: "account.profile", UserID: u.ID, Actor: u.Name(), IP: c.ip, Device: c.device(), Message: "Profile updated"})
	writeJSON(w, http.StatusOK, map[string]any{"user": toAuthUser(u), "csrfToken": c.sess.CSRFToken})
}

// changePassword: the current password is required; other sessions are signed
// out, this one stays signed in.
func (a *API) changePassword(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	var body struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	// Wrong current passwords count as failed sign-ins (same lockout).
	key := strings.ToLower(c.user.Username) + "|" + c.ip
	if d := a.Auth.LockedFor(r.Context(), key); d > 0 {
		secs := int(math.Ceil(d.Seconds()))
		writeJSON(w, http.StatusTooManyRequests, map[string]any{"message": "Too many attempts; try again later.", "code": "locked", "retryAfterSeconds": secs})
		return
	}
	err := a.Auth.ChangeOwnPassword(r.Context(), c.user.ID, body.CurrentPassword, body.NewPassword, c.sess.ID)
	switch {
	case errors.Is(err, auth.ErrWrongPassword):
		a.Auth.RecordFailure(r.Context(), key)
		writeErr(w, http.StatusBadRequest, "wrong_password", "The current password is not correct.")
		return
	case errors.Is(err, auth.ErrWeakPassword):
		writeErr(w, http.StatusBadRequest, "weak_password", "The new password cannot be empty.")
		return
	case err != nil:
		fail(w, err)
		return
	}
	a.Activity.RecordEvent(r.Context(), activity.Event{Type: "account.password", UserID: c.user.ID, Actor: c.user.Name(), IP: c.ip, Device: c.device(), Message: "Password changed"})
	w.WriteHeader(http.StatusNoContent)
}
