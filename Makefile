.PHONY: help test demo math echo time replay diff sample install clean

help:
	@echo "mcpx — make targets"
	@echo "  make test        run the full test suite (no deps)"
	@echo "  make demo        open the TUI connected to the math example server"
	@echo "  make math        same as demo"
	@echo "  make echo        open the TUI connected to the echo example server"
	@echo "  make time        open the TUI connected to the time example server"
	@echo "  make sample      regenerate recordings/math-quickstart.mcpx"
	@echo "  make replay F=… replay a saved .mcpx file (prints exit code)"
	@echo "  make diff A=… B=… diff two recordings"
	@echo "  make install     symlink bin/mcpx into ~/.local/bin"

test:
	node test/run.mjs

demo math:
	node bin/mcpx connect "node examples/math-server.mjs"

echo:
	node bin/mcpx connect "node examples/echo-server.mjs"

time:
	node bin/mcpx connect "node examples/time-server.mjs"

sample:
	node scripts/gen-sample.mjs

replay:
	@if [ -z "$(F)" ]; then echo "usage: make replay F=path/to/file.mcpx"; exit 2; fi
	node bin/mcpx replay $(F)

diff:
	@if [ -z "$(A)" ] || [ -z "$(B)" ]; then echo "usage: make diff A=a.mcpx B=b.mcpx"; exit 2; fi
	node bin/mcpx diff $(A) $(B)

install:
	chmod +x bin/mcpx
	mkdir -p $$HOME/.local/bin
	ln -sf $$PWD/bin/mcpx $$HOME/.local/bin/mcpx
	@echo "linked $$HOME/.local/bin/mcpx -> $$PWD/bin/mcpx"
	@echo "make sure $$HOME/.local/bin is on PATH"

clean:
	rm -rf node_modules
