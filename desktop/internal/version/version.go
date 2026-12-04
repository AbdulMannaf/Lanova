// Package version holds build metadata. Values are injected at build time with
// -ldflags "-X lanova/desktop/internal/version.Version=1.0.0 ..." by scripts/build.*.
package version

var (
	Version = "1.0.0-dev"
	Commit  = "unknown"
	Date    = "unknown"
)

// Product is the user-facing application name.
const Product = "Lanova"
