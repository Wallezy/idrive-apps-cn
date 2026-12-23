#pragma once
#include <algorithm>
#include <cctype>
#include <ctime>
#include <dirent.h>
#include <fcntl.h>
#include <fstream>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

namespace hud_policy {

inline bool supportsHud(const std::string& targets) {
    return ("," + targets + ",").find(",hud:800x480,") != std::string::npos;
}

// cluster-render reports layers and scenes separately. An app can keep its
// panel active while releasing its HUD, so app presence alone is insufficient.
inline bool occupied(std::istream& status) {
    std::string line;
    while (std::getline(status, line)) {
        if (line.rfind("layer ", 0) != 0 && line.rfind("scene ", 0) != 0) continue;
        if (line.find(" on hud,") == std::string::npos && line.find(" on hud:") == std::string::npos) continue;
        if (line.find(" of xu_amap_hud on hud") != std::string::npos) continue;
        if (line.find(": shown") != std::string::npos) return true;
    }
    return false;
}

// Match the six-second leases and reinstall suffixes in kit/hud_claim.js.
inline bool redlineHeld(const char* dir, time_t now) {
    DIR* claims = ::opendir(dir);
    if (!claims) return false;
    bool held = false;
    while (dirent* entry = ::readdir(claims)) {
        std::string name(entry->d_name);
        if (name != "redline" && (name.rfind("redline.u", 0) != 0 || name.size() <= 9 ||
            name.find_first_not_of("0123456789", 9) != std::string::npos)) continue;
        int fd = ::openat(::dirfd(claims), entry->d_name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
        if (fd < 0) continue;
        struct stat st{};
        char data[256];
        if (::fstat(fd, &st) == 0 && S_ISREG(st.st_mode) && st.st_size > 0 && st.st_size < static_cast<off_t>(sizeof(data)) &&
            now >= st.st_mtime && now - st.st_mtime < 6 && ::read(fd, data, sizeof(data)) == st.st_size) {
            std::string json(data, st.st_size);
            json.erase(std::remove_if(json.begin(), json.end(), [](unsigned char c) { return std::isspace(c); }), json.end());
            held = json.find("\"held\":true") != std::string::npos;
        }
        ::close(fd);
        if (held) break;
    }
    ::closedir(claims);
    return held;
}

// Cards Pro owns its transient frame. Skip an in-flight grab and bound the
// extra load even if both clients happen to start in the same scheduling tick.
inline bool grabbing(const char* proc) {
    DIR* tasks = ::opendir(proc);
    if (!tasks) return false;
    bool busy = false;
    while (dirent* task = ::readdir(tasks)) {
        if (!std::isdigit(static_cast<unsigned char>(task->d_name[0]))) continue;
        std::ifstream comm(std::string(proc) + "/" + task->d_name + "/comm");
        std::string name;
        if (std::getline(comm, name) && name == "winston-grabber") {
            busy = true;
            break;
        }
    }
    ::closedir(tasks);
    return busy;
}

} // namespace hud_policy
