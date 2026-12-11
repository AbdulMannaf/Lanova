package fsx

// RealPath returns the final path of an existing item with every symbolic
// link, junction and mounted folder followed.
func RealPath(p string) (string, error) { return realPath(p) }
