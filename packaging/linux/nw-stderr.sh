# These native Chromium messages come from X11's first lookup of portal formats
# and the DevTools frontend losing track of a removed node. Keep app errors visible.
if sed -uE '' </dev/null 2>/dev/null; then
	exec 2> >(LC_ALL=C sed -uE '
		\@^\[[0-9:./]+:ERROR:ui/gfx/x/atom_cache\.cc:[0-9]+\] Add application/vnd\.portal\.(filetransfer|files) to kAtomsToCache$@d
		\@^\[[0-9:./]+:ERROR:CONSOLE:[0-9]+\] "parentId or nodeId could not be resolved to a node", source: devtools://devtools/bundled/core/sdk/sdk\.js \([0-9]+\)$@d
	' >&2)
fi
