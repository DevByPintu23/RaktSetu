CXX = g++
CXXFLAGS = -O2 -std=c++17

all: distance_radar

distance_radar: distance_radar.cpp
	$(CXX) $(CXXFLAGS) distance_radar.cpp -o distance_radar

clean:
	rm -f distance_radar distance_radar.exe