//go:build !production

package main

// isDevBuild replaces v2's runtime.Environment(ctx).BuildType == "dev".
//
// Wails v3 no longer reports a build type through the environment (its
// EnvironmentInfo only carries OS/Arch/Debug/OSInfo/PlatformInfo), and the
// official build tasks do not pass a `dev` tag either: the Windows task compiles
// DEV=true builds with only EXTRA_TAGS, and reserves `production` for everything
// else. So "not production" is the faithful v3 equivalent — and it is the same
// convention Wails uses internally (see pkg/application/application_dev.go).
//
// Consequence worth knowing: `wails3 build` always passes `production`, so a
// debug build with devtools enabled is still treated as production here. That is
// deliberate — the plugin developer mode below is only ever enabled by an actual
// `wails3 dev` run.
const isDevBuild = true
