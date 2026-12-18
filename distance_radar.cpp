#include <cmath>
#include <iostream>

double haversine_km(double lat1, double lon1, double lat2, double lon2) {
    const double R = 6371.0;
    const double PI = 3.14159265358979323846;
    double dLat = (lat2 - lat1) * PI / 180.0;
    double dLon = (lon2 - lon1) * PI / 180.0;
    double a = std::sin(dLat / 2) * std::sin(dLat / 2) +
               std::cos(lat1 * PI / 180.0) * std::cos(lat2 * PI / 180.0) *
               std::sin(dLon / 2) * std::sin(dLon / 2);
    return R * 2.0 * std::atan2(std::sqrt(a), std::sqrt(1.0 - a));
}

int next_radius_km(int current_km) {
    if (current_km < 10) return 10;
    return 25;
}

int main() {
    double dist = haversine_km(26.5961, 85.4906, 26.6200, 85.5100);
    std::cout << "Distance km: " << dist << ", Next radius: " << next_radius_km(5) << "\n";
    return 0;
}