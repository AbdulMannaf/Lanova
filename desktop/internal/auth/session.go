package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"lanova/desktop/internal/db"
)

const (
	// SessionTTL: a session expires after this long without use (sliding).
	SessionTTL = 7 * 24 * time.Hour
	// sessionTouchEvery limits last_seen writes to one per interval per session.
	sessionTouchEvery = 5 * time.Minute
	maxFailures       = 5
	lockDuration      = 5 * time.Minute
	failureWindow     = 15 * time.Minute
)

// Errors returned by Login / Resolve.
var (
	ErrInvalidCredentials = errors.New("invalid username or password")
	ErrUnauthenticated    = errors.New("not signed in")
)

// LockedError means too many failed attempts.
type LockedError struct{ RetryAfter time.Duration }

func (e *LockedError) Error() string { return "too many failed sign-in attempts; try again later" }

// Session is an authenticated browser or API client.
type Session struct {
	ID         int64     `json:"id"`
	UserID     int64     `json:"userId"`
	CSRFToken  string    `json:"-"`
	IP         string    `json:"ip"`
	UserAgent  string    `json:"userAgent"`
	CreatedAt  time.Time `json:"createdAt"`
	LastSeenAt time.Time `json:"lastSeenAt"`
	ExpiresAt  time.Time `json:"expiresAt"`
}

func randomToken(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err) // crypto/rand never fails on supported platforms
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func hashToken(t string) string {
	h := sha256.Sum256([]byte(t))
	return hex.EncodeToString(h[:])
}

// Login verifies credentials with throttling and creates a session.
// It returns the raw token (sent to the client once, never stored).
func (s *Service) Login(ctx context.Context, username, password, ip, userAgent string) (*User, *Session, string, error) {
	key := truncate(strings.ToLower(strings.TrimSpace(username)), 120) + "|" + ip
	if d := s.LockedFor(ctx, key); d > 0 {
		return nil, nil, "", &LockedError{RetryAfter: d}
	}
	var id int64
	var hash string
	var enabled bool
	err := s.db.QueryRowContext(ctx, `SELECT id, password_hash, enabled FROM users WHERE lower(username) = lower(?)`, strings.TrimSpace(username)).Scan(&id, &hash, &enabled)
	if errors.Is(err, sql.ErrNoRows) {
		VerifyPassword(dummyHash, password) // equalise timing
		s.RecordFailure(ctx, key)
		return nil, nil, "", ErrInvalidCredentials
	} else if err != nil {
		return nil, nil, "", err
	}
	if !VerifyPassword(hash, password) || !enabled {
		s.RecordFailure(ctx, key)
		return nil, nil, "", ErrInvalidCredentials
	}
	_, _ = s.db.ExecContext(ctx, `DELETE FROM login_attempts WHERE "key" = ?`, key)
	u, err := s.GetUser(ctx, id)
	if err != nil {
		return nil, nil, "", err
	}
	token := randomToken(32)
	sess := &Session{UserID: id, CSRFToken: randomToken(24), IP: ip, UserAgent: truncate(userAgent, 300), CreatedAt: time.Now().UTC()}
	sess.LastSeenAt = sess.CreatedAt
	sess.ExpiresAt = sess.CreatedAt.Add(SessionTTL)
	sess.ID, err = db.InsertID(ctx, s.db, `INSERT INTO sessions (token_hash, csrf_token, user_id, ip, user_agent, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		hashToken(token), sess.CSRFToken, id, ip, sess.UserAgent, fmtTime(sess.CreatedAt), fmtTime(sess.LastSeenAt), fmtTime(sess.ExpiresAt))
	if err != nil {
		return nil, nil, "", err
	}
	return u, sess, token, nil
}

func (s *Service) LockedFor(ctx context.Context, key string) time.Duration {
	var until sql.NullString
	if err := s.db.QueryRowContext(ctx, `SELECT locked_until FROM login_attempts WHERE "key" = ?`, key).Scan(&until); err != nil || !until.Valid {
		return 0
	}
	t, err := time.Parse(time.RFC3339Nano, until.String)
	if err != nil {
		return 0
	}
	return time.Until(t)
}

func (s *Service) RecordFailure(ctx context.Context, key string) {
	var failures int
	var last string
	err := s.db.QueryRowContext(ctx, `SELECT failures, last_failure FROM login_attempts WHERE "key" = ?`, key).Scan(&failures, &last)
	if lt, perr := time.Parse(time.RFC3339Nano, last); err != nil || perr != nil || time.Since(lt) > failureWindow {
		failures = 0
	}
	failures++
	var locked any
	if failures >= maxFailures {
		locked = fmtTime(time.Now().UTC().Add(lockDuration))
		failures = 0
	}
	_, _ = s.db.ExecContext(ctx, s.db.Dialect().Upsert("login_attempts", []string{"key", "failures", "last_failure", "locked_until"}, []string{"key"}),
		key, failures, now(), locked)
}

// Resolve returns the session and user for a raw token, extending the session
// (sliding expiry). Disabled users and revoked/expired sessions are rejected.
func (s *Service) Resolve(ctx context.Context, token string) (*Session, *User, error) {
	if token == "" {
		return nil, nil, ErrUnauthenticated
	}
	sess := &Session{}
	var created, seen, expires string
	var revoked sql.NullString
	var enabled bool
	err := s.db.QueryRowContext(ctx, `SELECT s.id, s.user_id, s.csrf_token, s.ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at, s.revoked_at, u.enabled
		FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, hashToken(token)).
		Scan(&sess.ID, &sess.UserID, &sess.CSRFToken, &sess.IP, &sess.UserAgent, &created, &seen, &expires, &revoked, &enabled)
	if err != nil {
		return nil, nil, ErrUnauthenticated
	}
	sess.CreatedAt, _ = time.Parse(time.RFC3339Nano, created)
	sess.LastSeenAt, _ = time.Parse(time.RFC3339Nano, seen)
	sess.ExpiresAt, _ = time.Parse(time.RFC3339Nano, expires)
	if revoked.Valid || !enabled || time.Now().After(sess.ExpiresAt) {
		return nil, nil, ErrUnauthenticated
	}
	if time.Since(sess.LastSeenAt) > sessionTouchEvery {
		sess.LastSeenAt = time.Now().UTC()
		sess.ExpiresAt = sess.LastSeenAt.Add(SessionTTL)
		_, _ = s.db.ExecContext(ctx, `UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?`, fmtTime(sess.LastSeenAt), fmtTime(sess.ExpiresAt), sess.ID)
	}
	u, err := s.GetUser(ctx, sess.UserID)
	if err != nil {
		return nil, nil, ErrUnauthenticated
	}
	return sess, u, nil
}

// Logout revokes the session of a raw token.
func (s *Service) Logout(ctx context.Context, token string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL`, now(), hashToken(token))
	return err
}

// RevokeSession revokes a session by id (Devices page "disconnect").
func (s *Service) RevokeSession(ctx context.Context, id int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, now(), id)
	return err
}

// RevokeUserSessions revokes every session of a user.
func (s *Service) RevokeUserSessions(ctx context.Context, userID int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`, now(), userID)
	return err
}

// ActiveSession is a session joined with its user, for the Devices page.
type ActiveSession struct {
	Session
	Username    string
	DisplayName string
	Revoked     bool
}

// Sessions lists sessions active in the last 30 days (newest first).
func (s *Service) Sessions(ctx context.Context) ([]ActiveSession, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT s.id, s.user_id, s.ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at, CASE WHEN s.revoked_at IS NULL THEN 0 ELSE 1 END, u.username, u.display_name
		FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.last_seen_at > ? ORDER BY s.last_seen_at DESC LIMIT 200`,
		fmtTime(time.Now().UTC().Add(-30*24*time.Hour)))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ActiveSession
	for rows.Next() {
		var a ActiveSession
		var c, l, e string
		if err := rows.Scan(&a.ID, &a.UserID, &a.IP, &a.UserAgent, &c, &l, &e, &a.Revoked, &a.Username, &a.DisplayName); err != nil {
			return nil, err
		}
		a.CreatedAt, _ = time.Parse(time.RFC3339Nano, c)
		a.LastSeenAt, _ = time.Parse(time.RFC3339Nano, l)
		a.ExpiresAt, _ = time.Parse(time.RFC3339Nano, e)
		out = append(out, a)
	}
	return out, rows.Err()
}

// SessionByID returns one session.
func (s *Service) SessionByID(ctx context.Context, id int64) (*Session, error) {
	all, err := s.Sessions(ctx)
	if err != nil {
		return nil, err
	}
	for _, a := range all {
		if a.ID == id {
			return &a.Session, nil
		}
	}
	return nil, ErrNotFound
}

// BlockIP blocks a client address and revokes its sessions.
func (s *Service) BlockIP(ctx context.Context, ip string) error {
	if _, err := s.db.ExecContext(ctx, s.db.Dialect().InsertIgnore("blocked_ips", []string{"ip", "blocked_at"}, []string{"ip"}), ip, now()); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `UPDATE sessions SET revoked_at = ? WHERE ip = ? AND revoked_at IS NULL`, now(), ip)
	return err
}

func (s *Service) UnblockIP(ctx context.Context, ip string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM blocked_ips WHERE ip = ?`, ip)
	return err
}

// IsBlocked reports whether an IP is blocked.
func (s *Service) IsBlocked(ctx context.Context, ip string) bool {
	var n int
	_ = s.db.QueryRowContext(ctx, `SELECT count(*) FROM blocked_ips WHERE ip = ?`, ip).Scan(&n)
	return n > 0
}

// BlockedIPs lists blocked addresses.
func (s *Service) BlockedIPs(ctx context.Context) (map[string]bool, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT ip FROM blocked_ips`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var ip string
		if err := rows.Scan(&ip); err != nil {
			return nil, err
		}
		out[ip] = true
	}
	return out, rows.Err()
}

func fmtTime(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}
