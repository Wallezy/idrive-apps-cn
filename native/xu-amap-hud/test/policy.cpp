#include "../src/hud_policy.h"
#include <cassert>
#include <sstream>

int main(int argc, char** argv) {
    assert(argc == 2);
    using namespace hud_policy;
    assert(supportsHud("map:1088x480,panel:1920x720,hud:800x480"));
    assert(!supportsHud("hud:480x240"));
    assert(!supportsHud("panel:1920x720"));
    std::istringstream own("layer 1 image of xu_amap_hud on hud, content z 0: shown\n"
                           "layer 2 image of cockpit on panel, content z 0: shown\n"
                           "layer 3 image of cockpit on hud, content z 0: hidden\n");
    assert(!occupied(own));
    std::istringstream cockpit("layer 2 image of cockpit on hud, content z 0: shown\n");
    std::istringstream cluster("scene 4 of cluster on hud: main, 0 KB: shown\n");
    assert(occupied(cockpit) && occupied(cluster));
    const std::string tmp(argv[1]);
    std::ofstream(tmp + "/redline.u987") << R"({"held":true})";
    const auto now = std::time(nullptr);
    assert(redlineHeld(argv[1], now));
    assert(!redlineHeld(argv[1], now + 6));
    std::ofstream(tmp + "/redline.u987") << R"({"held":false})";
    std::ofstream(tmp + "/redline.tmp") << R"({"held":true})";
    assert(!redlineHeld(argv[1], now));
    assert(!grabbing(argv[1]));
    ::mkdir((tmp + "/123").c_str(), 0700);
    std::ofstream(tmp + "/123/comm") << "winston-grabber\n";
    assert(grabbing(argv[1]));
}
