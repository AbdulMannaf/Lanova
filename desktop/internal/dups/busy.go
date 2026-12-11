package dups

// Busy reports whether any user's scan is queued, running or paused.
func (m *Manager) Busy() bool {
	m.mu.Lock()
	jobs := append([]*job(nil), m.jobs...)
	m.mu.Unlock()
	for _, j := range jobs {
		if active(j.snapshot().Status) {
			return true
		}
	}
	return false
}
