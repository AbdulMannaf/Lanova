// Package hostpower powers off the host computer after a countdown
// (docs/API.md "Shutting down the host"). The OS commands sit behind Runner so
// tests never shut anything down.
package hostpower

import "time"

// Countdown is the delay between scheduling and the power-off.
const Countdown = 60 * time.Second

// Runner starts and cancels the operating system's shutdown countdown.
type Runner interface {
	// Supported reports whether this host can power off.
	Supported() bool
	// Schedule starts a power-off in Countdown.
	Schedule() error
	// Cancel stops a scheduled power-off.
	Cancel() error
}

// System returns the runner for this operating system.
func System() Runner { return newSystem() }
