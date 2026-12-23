CXX ?= g++
sources := $(sort $(wildcard src/*.cpp))

.PHONY: target
target: build/xu-amap-hud-daemon

build/xu-amap-hud-daemon: $(sources) $(wildcard src/*.h)
	mkdir -p build
	$(CXX) -std=c++17 -O2 -pthread -static -s -Wl,--build-id=none $(sources) -o $@
