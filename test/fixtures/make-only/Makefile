all: build

build:
	mkdir -p out && echo hello > out/hello.txt

dist: build
	mkdir -p dist && tar -czf dist/hello-make.tar.gz -C out .

test:
	test -f out/hello.txt

.PHONY: all build dist test
