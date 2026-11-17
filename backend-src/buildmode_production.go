//go:build production

package main

// See buildmode_dev.go for why dev detection is keyed off the absence of the
// `production` build tag instead of v2's runtime.Environment(ctx).BuildType.
const isDevBuild = false
