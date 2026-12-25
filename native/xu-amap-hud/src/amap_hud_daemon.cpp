// HXYerror Amap HUD with ID7 Store lifecycle and shared HUD arbitration.
#include "hud_policy.h"
#include "amap_vision.h"
#include "hud_tracker.h"
#include "hud_renderer.h"
#include "cluster_render_ipc.h"

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <deque>
#include <dirent.h>
#include <fcntl.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>
#include <vector>

using namespace amap_hud;

namespace {

std::atomic<bool> gStop{false};

void onSignal(int) {
    gStop.store(true);
}

int64_t monoMs() {
    auto now = std::chrono::steady_clock::now().time_since_epoch();
    return std::chrono::duration_cast<std::chrono::milliseconds>(now).count();
}

double readBootUptimeSec() {
    FILE* f = std::fopen("/proc/uptime", "rb");
    if (!f) return 999.0;
    char buf[64] = {};
    size_t n = std::fread(buf, 1, sizeof(buf) - 1, f);
    std::fclose(f);
    if (n == 0) return 999.0;
    return std::atof(buf);
}

struct DaemonConfig {
    bool enabled = false;
    bool showTurnAndLanes = true;
    bool showTrafficLight = true;
    bool showSpeedCamera = true;
    bool showOverspeedFlash = true;
    bool showTachAndGear = false;
    bool showPedals = false;
    bool showTemps = false;
    bool ambientSync = false;
    int offsetX = 0;
    int offsetY = 0;
    int captureFps = 4;
};

// Simple JSON parser/writer for `/var/opt/xu-amap-hud/state/config-cn.json` and HMI control commands
bool getJsonBool(const std::string& s, const char* key, bool defVal) {
    std::string pat = std::string("\"") + key + "\":";
    size_t p = s.find(pat);
    if (p == std::string::npos) return defVal;
    p += pat.size();
    while (p < s.size() && (s[p] == ' ' || s[p] == '\t')) p++;
    if (s.compare(p, 4, "true") == 0) return true;
    if (s.compare(p, 5, "false") == 0) return false;
    return defVal;
}

int getJsonInt(const std::string& s, const char* key, int defVal) {
    std::string pat = std::string("\"") + key + "\":";
    size_t p = s.find(pat);
    if (p == std::string::npos) return defVal;
    p += pat.size();
    while (p < s.size() && (s[p] == ' ' || s[p] == '\t')) p++;
    return std::atoi(s.c_str() + p);
}

std::string getJsonStr(const std::string& s, const char* key) {
    std::string pat = std::string("\"") + key + "\":\"";
    size_t p = s.find(pat);
    if (p == std::string::npos) return {};
    p += pat.size();
    size_t e = s.find('"', p);
    return e == std::string::npos ? std::string{} : s.substr(p, e - p);
}

void saveConfig(const std::string& path, const DaemonConfig& cfg);

void loadConfig(const std::string& path, DaemonConfig& cfg) {
    FILE* f = std::fopen(path.c_str(), "rb");
    if (!f) return;
    char buf[2048] = {};
    size_t n = std::fread(buf, 1, sizeof(buf) - 1, f);
    std::fclose(f);
    std::string s(buf, n);
    int schemaVer          = getJsonInt(s, "schema_ver", 0);
    cfg.enabled            = getJsonBool(s, "enabled", cfg.enabled);
    cfg.showTurnAndLanes   = getJsonBool(s, "show_turn", cfg.showTurnAndLanes);
    cfg.showTrafficLight   = getJsonBool(s, "show_light", cfg.showTrafficLight);
    cfg.showSpeedCamera    = getJsonBool(s, "show_cam", cfg.showSpeedCamera);
    cfg.showOverspeedFlash = getJsonBool(s, "show_overspeed", cfg.showOverspeedFlash);
    cfg.showTachAndGear    = getJsonBool(s, "show_tach", cfg.showTachAndGear);
    cfg.showPedals         = getJsonBool(s, "show_pedals", cfg.showPedals);
    cfg.showTemps          = (schemaVer >= 2) ? getJsonBool(s, "show_temps", cfg.showTemps) : false;
    cfg.ambientSync        = getJsonBool(s, "ambient_sync", cfg.ambientSync);
    cfg.offsetX            = std::clamp(getJsonInt(s, "offset_x", cfg.offsetX), -180, 180);
    cfg.offsetY            = std::clamp(getJsonInt(s, "offset_y", cfg.offsetY), -120, 120);
    cfg.captureFps         = std::clamp(getJsonInt(s, "fps", cfg.captureFps), 2, 8);
    if (schemaVer < 2) {
        saveConfig(path, cfg);
    }
}

void saveConfig(const std::string& path, const DaemonConfig& cfg) {
    std::string tmp = path + ".tmp";
    FILE* f = std::fopen(tmp.c_str(), "wb");
    if (!f) return;
    std::fprintf(
        f,
        "{\n  \"schema_ver\": 2,\n  \"enabled\": %s,\n  \"show_turn\": %s,\n  \"show_light\": %s,\n  \"show_cam\": %s,\n"
        "  \"show_overspeed\": %s,\n  \"show_tach\": %s,\n  \"show_pedals\": %s,\n  \"show_temps\": %s,\n  \"ambient_sync\": %s,\n  \"offset_x\": %d,\n  \"offset_y\": %d,\n  \"fps\": %d\n}\n",
        cfg.enabled ? "true" : "false",
        cfg.showTurnAndLanes ? "true" : "false",
        cfg.showTrafficLight ? "true" : "false",
        cfg.showSpeedCamera ? "true" : "false",
        cfg.showOverspeedFlash ? "true" : "false",
        cfg.showTachAndGear ? "true" : "false",
        cfg.showPedals ? "true" : "false",
        cfg.showTemps ? "true" : "false",
        cfg.ambientSync ? "true" : "false",
        cfg.offsetX, cfg.offsetY, cfg.captureFps
    );
    std::fclose(f);
    std::rename(tmp.c_str(), path.c_str());
}

// Read Linux `/proc` health metrics for non-false-positive watchdog
struct HealthSnap {
    double selfAnonMb = 0.0;
    double sysAvailMb = 2048.0;
    double cpuPct1Core = 0.0;
};

class ResourceGuard {
public:
    HealthSnap sample(pid_t childPid, int64_t nowMs) {
        HealthSnap h;
        h.selfAnonMb = readPidAnonMb(::getpid()) + (childPid > 0 ? readPidAnonMb(childPid) : 0.0);
        h.sysAvailMb = readMemAvailMb();

        double cumCpuSec = readPidCpuSec(::getpid(), true) + (childPid > 0 ? readPidCpuSec(childPid, false) : 0.0);
        hist_.emplace_back(nowMs, cumCpuSec);
        while (hist_.size() > 2 && (nowMs - hist_.front().first) > 5000) {
            hist_.pop_front();
        }
        double dtSec = std::max(0.2, (nowMs - hist_.front().first) / 1000.0);
        h.cpuPct1Core = std::max(0.0, (cumCpuSec - hist_.front().second) / dtSec * 100.0);
        return h;
    }

private:
    static double readPidAnonMb(pid_t pid) {
        char p[64];
        std::snprintf(p, sizeof(p), "/proc/%d/status", (int)pid);
        FILE* f = std::fopen(p, "rb");
        if (!f) return 0.0;
        char line[256];
        double mb = 0.0;
        while (std::fgets(line, sizeof(line), f)) {
            if (std::strncmp(line, "RssAnon:", 8) == 0) {
                mb = std::atof(line + 8) / 1024.0;
                break;
            }
        }
        std::fclose(f);
        return mb;
    }

    static double readPidCpuSec(pid_t pid, bool includeChildren) {
        char p[64];
        std::snprintf(p, sizeof(p), "/proc/%d/stat", (int)pid);
        FILE* f = std::fopen(p, "rb");
        if (!f) return 0.0;
        char buf[1024] = {};
        size_t n = std::fread(buf, 1, sizeof(buf) - 1, f);
        std::fclose(f);
        if (n == 0) return 0.0;
        char* rp = std::strrchr(buf, ')');
        if (!rp || !rp[1]) return 0.0;
        unsigned long ut = 0, st = 0;
        long cut = 0, cst = 0;
        // Fields after ") ": state(1) ppid(2) pgrp(3) session(4) tty(5) tpgid(6) flags(7)
        // minflt(8) cminflt(9) majflt(10) cmajflt(11) utime(12) stime(13) cutime(14) cstime(15)
        int matched = std::sscanf(
            rp + 2,
            "%*c %*d %*d %*d %*d %*d %*u %*u %*u %*u %*u %lu %lu %ld %ld",
            &ut, &st, &cut, &cst
        );
        if (matched < 2) return 0.0;
        long clk = ::sysconf(_SC_CLK_TCK);
        if (clk <= 0) clk = 100;
        double ticks = (double)(ut + st) + (includeChildren && matched >= 4 ? (double)(cut + cst) : 0.0);
        return ticks / (double)clk;
    }

    static double readMemAvailMb() {
        FILE* f = std::fopen("/proc/meminfo", "rb");
        if (!f) return 2048.0;
        char line[256];
        double availKb = -1.0;
        while (std::fgets(line, sizeof(line), f)) {
            if (std::strncmp(line, "MemAvailable:", 13) == 0) {
                availKb = std::atof(line + 13);
                break;
            }
        }
        std::fclose(f);
        return availKb > 0 ? (availKb / 1024.0) : 2048.0;
    }

    std::deque<std::pair<int64_t, double>> hist_;
};

// One-shot frames from `winston-grabber` in a private tmpfs working directory.
class GrabberStream {
public:
    static constexpr int kW = 1920;
    static constexpr int kH = 720;

    ~GrabberStream() { stop(); }

    pid_t childPid() const { return -1; }
    const char* modeName() const { return "shm-oneshot"; }
    int detectedBpp() const { return bpp_; }
    bool detectedSwap() const { return swapRB_; }
    bool isSwapLocked() const { return swapLocked_; }
    void setSwapRB(bool v, bool lockIt = true) { swapRB_ = v; if (lockIt) swapLocked_ = true; }

    void stop() {
        ::unlink("/dev/shm/xu-amap-hud/snap.rgb");
    }

    int detectedRawW() const { return rawW_; }
    int detectedRawH() const { return rawH_; }

    bool pollFrame(int fps, bool cardsInstalled, bool activeNavScene, std::vector<uint8_t>& outRgba1920, int64_t nowMs) {
        int effectiveFps = activeNavScene ? std::clamp(fps, 2, cardsInstalled ? 2 : 4) : 1;
        int intervalMs = activeNavScene ? std::max(250, 1000 / std::max(1, effectiveFps)) : 1200;
        if (lastGrabElapsedMs_ > 320) {
            intervalMs = std::max(intervalMs, 1500);
        } else if (lastGrabElapsedMs_ > 180) {
            intervalMs = std::max(intervalMs, 750);
        }
        if (consecutiveFail_ >= 2) {
            intervalMs = std::max(intervalMs, 2500); // gentle backoff if Weston display is blank/transitioning
        }
        if (nowMs - lastShmGrabMs_ < intervalMs) return false;
        // Respect another capture client, including Cards Pro and legacy services.
        if (hud_policy::grabbing("/proc")) {
            lastShmGrabMs_ = nowMs;
            return false;
        }
        int64_t g0 = monoMs();
        bool ok = grabSingleShmRgb(outRgba1920);
        int64_t g1 = monoMs();
        lastGrabElapsedMs_ = g1 - g0;
        lastShmGrabMs_ = g1;
        if (ok) {
            consecutiveFail_ = 0;
        } else {
            consecutiveFail_++;
        }
        return ok;
    }

private:
    bool grabSingleShmRgb(std::vector<uint8_t>& outRgba) {
        ::mkdir("/dev/shm/xu-amap-hud", 0755);
        const char* shmFile = "/dev/shm/xu-amap-hud/snap.rgb";
        ::unlink(shmFile);

        pid_t c = ::fork();
        if (c == 0) {
            ::setpgid(0, 0);
            ::setenv("XDG_RUNTIME_DIR", "/run/wayland", 1);
            int devNull = ::open("/dev/null", O_WRONLY);
            if (devNull >= 0) {
                ::dup2(devNull, STDOUT_FILENO);
                ::dup2(devNull, STDERR_FILENO);
                ::close(devNull);
            }
            ::execl("/usr/bin/winston-grabber", "winston-grabber",
                    "-s", "center", shmFile, static_cast<char*>(nullptr));
            ::_exit(127);
        }
        if (c < 0) return false;

        int st = 0;
        int waitedMs = 0;
        while (waitedMs < 1200) {
            pid_t r = ::waitpid(c, &st, WNOHANG);
            if (r == c) break;
            ::usleep(5000);
            waitedMs += 5;
        }
        if (waitedMs >= 1200) {
            ::kill(-c, SIGKILL);
            ::waitpid(c, &st, 0);
            ::unlink(shmFile);
            return false;
        }
        if (!WIFEXITED(st) || WEXITSTATUS(st) != 0) {
            ::unlink(shmFile);
            return false;
        }

        struct stat sb{};
        if (::stat(shmFile, &sb) != 0 || sb.st_size <= 0) {
            ::unlink(shmFile);
            return false;
        }
        int srcW = 0, srcH = 0, detectedBpp = 0;
        if (!AmapVisionDetector::inferRawFrameDimensions((uint64_t)sb.st_size, srcW, srcH, detectedBpp)) {
            ::unlink(shmFile);
            return false;
        }

        rawBuf_.resize((size_t)sb.st_size);
        FILE* f = std::fopen(shmFile, "rb");
        if (!f) {
            ::unlink(shmFile);
            return false;
        }
        size_t rd = std::fread(rawBuf_.data(), 1, rawBuf_.size(), f);
        std::fclose(f);
        ::unlink(shmFile);
        if (rd != rawBuf_.size()) {
            return false;
        }

        if (bpp_ != detectedBpp) {
            swapLocked_ = false;
            swapRB_ = detectedBpp == 4;
        }
        rawW_ = srcW;
        rawH_ = srcH;
        bpp_ = detectedBpp;
        if (detectedBpp == 4 && !swapLocked_) {
            // Native XRGB8888 stores B, G, R, X in little-endian order.
            swapRB_ = true;
        }
        if (srcW == kW && srcH == kH) {
            convertRawToRgba(rawBuf_.data(), kW, kH, detectedBpp, swapRB_, outRgba);
        } else {
            convertRawToRgba(rawBuf_.data(), srcW, srcH, detectedBpp, swapRB_, srcRgbaBuf_);
            AmapVisionDetector::normalizeRgbaTo1920x720(srcRgbaBuf_.data(), srcW, srcH, outRgba);
        }
        framesRead_++;
        return true;
    }

    static void convertRawToRgba(const uint8_t* src, int w, int h, int bpp, bool swapRB, std::vector<uint8_t>& outRgba) {
        const size_t npx = (size_t)w * (size_t)h;
        outRgba.resize(npx * 4);
        if (bpp == 3) {
            const uint8_t* s = src;
            uint8_t* d = outRgba.data();
            for (size_t i = 0; i < npx; ++i, s += 3, d += 4) {
                d[0] = s[0]; d[1] = s[1]; d[2] = s[2]; d[3] = 255;
            }
        } else if (!swapRB) {
            std::memcpy(outRgba.data(), src, npx * 4);
            uint8_t* d = outRgba.data();
            for (size_t i = 0; i < npx; ++i) d[i * 4 + 3] = 255;
        } else {
            const uint32_t* s32 = reinterpret_cast<const uint32_t*>(src);
            uint32_t* d32 = reinterpret_cast<uint32_t*>(outRgba.data());
            for (size_t i = 0; i < npx; ++i) {
                uint32_t v = s32[i];
                // Little-endian `[B, G, R, A]` (`0xAABBGGRR`) -> `[R, G, B, 0xFF]` (`0xFFBBGGRR` swapped R<->B):
                d32[i] = 0xFF000000u | ((v & 0x000000FFu) << 16) | (v & 0x0000FF00u) | ((v & 0x00FF0000u) >> 16);
            }
        }
    }

    int rawW_ = 0;
    int rawH_ = 0;
    int bpp_ = 4;
    bool swapRB_ = true;
    bool swapLocked_ = false;
    int consecutiveFail_ = 0;
    uint64_t framesRead_ = 0;
    int64_t lastShmGrabMs_ = 0;
    int64_t lastGrabElapsedMs_ = 0;
    std::vector<uint8_t> rawBuf_;
    std::vector<uint8_t> srcRgbaBuf_;
};

// Lookup group GID directly from `/etc/group` (avoids glibc NSS `getgrnam` dlopen in static binaries!)
int lookupGroupGid(const char* groupName) {
    FILE* f = std::fopen("/etc/group", "rb");
    if (!f) return -1;
    char line[512];
    size_t nlen = std::strlen(groupName);
    int gid = -1;
    while (std::fgets(line, sizeof(line), f)) {
        if (std::strncmp(line, groupName, nlen) == 0 && line[nlen] == ':') {
            const char* p = std::strchr(line + nlen + 1, ':');
            if (p && p[1]) gid = std::atoi(p + 1);
            break;
        }
    }
    std::fclose(f);
    return gid;
}

// Local UNIX control socket (`/dev/shm/xu-amap-hud/ctl.sock`, group `tm_oap_app` 0660) for the BMW iDrive 7 HMI App
class ControlServer {
public:
    bool connected() const { return !clients_.empty(); }

    bool openServer(const char* dirPath, const char* sockPath) {
        if (::mkdir(dirPath, 0700) != 0 && errno != EEXIST) return false;
        struct stat dir{};
        if (::lstat(dirPath, &dir) != 0 || !S_ISDIR(dir.st_mode) || dir.st_uid != 0) return false;
        int gid = lookupGroupGid("tm_oap_app");
        if (gid < 0 || ::chown(dirPath, 0, gid) != 0 || ::chmod(dirPath, 0750) != 0) return false;
        ::unlink(sockPath);

        srvFd_ = ::socket(AF_UNIX, SOCK_STREAM, 0);
        if (srvFd_ < 0) return false;
        int flags = ::fcntl(srvFd_, F_GETFL, 0);
        if (flags >= 0) ::fcntl(srvFd_, F_SETFL, flags | O_NONBLOCK);

        struct sockaddr_un addr{};
        addr.sun_family = AF_UNIX;
        std::strncpy(addr.sun_path, sockPath, sizeof(addr.sun_path) - 1);
        if (::bind(srvFd_, reinterpret_cast<struct sockaddr*>(&addr), sizeof(addr)) != 0) {
            ::close(srvFd_);
            srvFd_ = -1;
            return false;
        }
        if (::chown(sockPath, 0, gid) != 0 || ::chmod(sockPath, 0660) != 0 ||
            ::listen(srvFd_, 6) != 0) return false;
        sockPath_ = sockPath;
        return true;
    }

    ~ControlServer() {
        for (int c : clients_) ::close(c);
        if (srvFd_ >= 0) ::close(srvFd_);
        if (!sockPath_.empty()) ::unlink(sockPath_.c_str());
    }

    template <typename StatusFn, typename CmdHandler>
    void pollClients(StatusFn&& makeStatusJson, CmdHandler&& onCmd) {
        if (srvFd_ < 0) return;
        while (true) {
            int c = ::accept(srvFd_, nullptr, nullptr);
            if (c < 0) break;
            int fl = ::fcntl(c, F_GETFL, 0);
            if (fl >= 0) ::fcntl(c, F_SETFL, fl | O_NONBLOCK);
            clients_.push_back(c);
            rxBufs_.emplace_back();
            sendLine(c, makeStatusJson());
        }

        char buf[1024];
        for (size_t i = 0; i < clients_.size();) {
            int c = clients_[i];
            ssize_t n = ::recv(c, buf, sizeof(buf) - 1, 0);
            if (n > 0) {
                rxBufs_[i].append(buf, (size_t)n);
                if (rxBufs_[i].size() > 16384) rxBufs_[i].clear();
                size_t pos = 0;
                while (true) {
                    size_t nl = rxBufs_[i].find('\n', pos);
                    if (nl == std::string::npos) break;
                    std::string line = rxBufs_[i].substr(pos, nl - pos);
                    if (!line.empty()) onCmd(line);
                    pos = nl + 1;
                }
                if (pos > 0) rxBufs_[i].erase(0, pos);
                ++i;
            } else if (n == 0 || (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR)) {
                ::close(c);
                clients_.erase(clients_.begin() + (ptrdiff_t)i);
                rxBufs_.erase(rxBufs_.begin() + (ptrdiff_t)i);
            } else {
                ++i;
            }
        }
    }

    void broadcast(const std::string& statusJson) {
        for (size_t i = 0; i < clients_.size();) {
            if (!sendLine(clients_[i], statusJson)) {
                ::close(clients_[i]);
                clients_.erase(clients_.begin() + (ptrdiff_t)i);
            } else {
                ++i;
            }
        }
    }

private:
    static bool sendLine(int fd, const std::string& s) {
        std::string line = s + "\n";
        int flags = 0;
#ifdef MSG_NOSIGNAL
        flags |= MSG_NOSIGNAL;
#endif
        ssize_t n = ::send(fd, line.data(), line.size(), flags);
        return n == (ssize_t)line.size();
    }

    int srvFd_ = -1;
    std::string sockPath_;
    std::vector<int> clients_;
    std::vector<std::string> rxBufs_;
};

} // namespace

int main(int argc, char** argv) {
    ::umask(0077);
    ::signal(SIGINT, onSignal);
    ::signal(SIGTERM, onSignal);
    ::signal(SIGPIPE, SIG_IGN);
    if (::nice(10) < 0) {}

    std::string configPath = "/var/opt/xu-amap-hud/state/config-cn.json";
    std::string renderSock = "/dev/shm/cluster-render/render.sock";
    for (int i = 1; i + 1 < argc; ++i) {
        if (std::strcmp(argv[i], "--config") == 0) configPath = argv[++i];
        else if (std::strcmp(argv[i], "--render-sock") == 0) renderSock = argv[++i];
    }

    ::mkdir("/var/opt/xu-amap-hud", 0755);
    ::mkdir("/var/opt/xu-amap-hud/state", 0755);

    DaemonConfig cfg;
    loadConfig(configPath, cfg);

    AmapVisionDetector detector;
    HudTemporalTracker tracker;
    ClusterRenderClient hudClient(renderSock, "xu_amap_hud");
    GrabberStream grabber;
    ResourceGuard guard;
    ControlServer ctl;
    if (!ctl.openServer("/dev/shm/xu-amap-hud", "/dev/shm/xu-amap-hud/ctl.sock")) return 1;

    std::vector<uint8_t> rgba1920;
    std::vector<uint8_t> hud800;
    FramePerception lastRaw{};
    TurnGuidanceData lastTurn{};
    HudDisplayState hudState{};

    double lastVisionMs = 0.0;
    uint64_t framesProcessed = 0;
    bool lowMemPaused = false;
    int anonBreachStreak = 0;
    int cpuBreachStreak = 0;
    int64_t lastTick1HzMs = 0;
    int64_t lastFlashTickMs = 0;
    int64_t lastWatchdogMs = 0;
    int liveSomeipSpeedKmh = -1;
    int64_t liveSomeipSpeedMs = 0;
    int liveSomeipRpm = -1;
    int64_t liveSomeipRpmMs = 0;
    char liveSomeipGear[8] = {};
    int64_t liveSomeipGearMs = 0;
    int liveSomeipThrottlePct = -1;
    int64_t liveSomeipThrottleMs = 0;
    int liveSomeipBrakePct = -1;
    int64_t liveSomeipBrakeMs = 0;
    bool liveSomeipAutoHold = false;
    int64_t liveSomeipAutoHoldMs = 0;
    int liveSomeipOilTempC = -999;
    int64_t liveSomeipOilTempMs = 0;
    int liveSomeipCoolantTempC = -999;
    int64_t liveSomeipCoolantTempMs = 0;
    int liveSomeipLatMg = -9999;
    int64_t liveSomeipLatMgMs = 0;
    int liveSomeipLonMg = -9999;
    int64_t liveSomeipLonMgMs = 0;

    std::string savedAmbientJson; // Persisted in `/var/opt/xu-amap-hud/state/ambient_backup.json` across power-off/reboots!
    const std::string ambientBackupPath = "/var/opt/xu-amap-hud/state/ambient_backup.json";
    if (FILE* af = std::fopen(ambientBackupPath.c_str(), "rb")) {
        char abuf[1024] = {};
        size_t an = std::fread(abuf, 1, sizeof(abuf) - 1, af);
        std::fclose(af);
        if (an > 2) savedAmbientJson.assign(abuf, an);
    }
    HealthSnap health{};


    auto getFreshSomeipSpeed = [&](int64_t nowMs) -> int {
        return (liveSomeipSpeedKmh >= 0 && (nowMs - liveSomeipSpeedMs) <= 6000) ? liveSomeipSpeedKmh : -1;
    };
    auto getFreshSomeipRpm = [&](int64_t nowMs) -> int {
        return (liveSomeipRpm >= 0 && (nowMs - liveSomeipRpmMs) <= 6000) ? liveSomeipRpm : -1;
    };
    auto getFreshSomeipThrottle = [&](int64_t nowMs) -> int {
        return (liveSomeipThrottlePct >= 0 && (nowMs - liveSomeipThrottleMs) <= 6000) ? liveSomeipThrottlePct : -1;
    };
    auto getFreshSomeipBrake = [&](int64_t nowMs) -> int {
        return (liveSomeipBrakePct >= 0 && (nowMs - liveSomeipBrakeMs) <= 6000) ? liveSomeipBrakePct : -1;
    };
    auto getFreshSomeipAutoHold = [&](int64_t nowMs) -> bool {
        return liveSomeipAutoHold && (nowMs - liveSomeipAutoHoldMs) <= 6000;
    };
    auto getFreshSomeipOilTemp = [&](int64_t nowMs) -> int {
        return (liveSomeipOilTempC > -100 && (nowMs - liveSomeipOilTempMs) <= 15000) ? liveSomeipOilTempC : -999;
    };
    auto getFreshSomeipCoolantTemp = [&](int64_t nowMs) -> int {
        return (liveSomeipCoolantTempC > -100 && (nowMs - liveSomeipCoolantTempMs) <= 15000) ? liveSomeipCoolantTempC : -999;
    };
    auto getFreshSomeipLatMg = [&](int64_t nowMs) -> int {
        return (liveSomeipLatMg > -9000 && (nowMs - liveSomeipLatMgMs) <= 6000) ? liveSomeipLatMg : -9999;
    };
    auto getFreshSomeipLonMg = [&](int64_t nowMs) -> int {
        return (liveSomeipLonMg > -9000 && (nowMs - liveSomeipLonMgMs) <= 6000) ? liveSomeipLonMg : -9999;
    };
    auto fillFreshPowertrain = [&](HudDisplayState& st, int64_t nowMs) {
        st.engineRpm = getFreshSomeipRpm(nowMs);
        st.throttlePct = getFreshSomeipThrottle(nowMs);
        st.brakePct = getFreshSomeipBrake(nowMs);
        st.autoHoldActive = getFreshSomeipAutoHold(nowMs);
        st.oilTempC = getFreshSomeipOilTemp(nowMs);
        st.coolantTempC = getFreshSomeipCoolantTemp(nowMs);
        st.latAccelMg = getFreshSomeipLatMg(nowMs);
        st.lonAccelMg = getFreshSomeipLonMg(nowMs);
        std::memset(st.gearText, 0, sizeof(st.gearText));
        if (liveSomeipGear[0] != '\0' && (nowMs - liveSomeipGearMs) <= 60000) {
            std::snprintf(st.gearText, sizeof(st.gearText), "%s", liveSomeipGear);
        }
    };

    bool hudBlocked = false;
    bool reverse = false;
    bool reverseSignal = false;
    int64_t reverseSignalMs = 0;
    bool cardsInstalled = false;
    int64_t nextCheckMs = 0;
    auto computeAmbientTarget = [&]() -> const char* {
        if (!cfg.enabled || !cfg.ambientSync || !hudState.visible) return "restore";
        if (hudState.overspeedAmbient) return "overspeed_red";
        return "restore";
    };

    std::string lastBroadcastAmbient = "restore";

    auto buildStatusJson = [&]() -> std::string {
        const char* sceneNames[] = {"NotAmap", "Idle/Overview", "Cruise", "Navigating"};
        char lightsDesc[128] = "none";
        if (!hudState.lights.empty()) {
            const char* cn[] = {"-", "红", "黄", "绿"};
            const char* dn[] = {"直", "左", "右", "掉头", "圆"};
            size_t off = 0;
            for (size_t i = 0; i < hudState.lights.size() && off + 24 < sizeof(lightsDesc); ++i) {
                const auto& l = hudState.lights[i];
                off += (size_t)std::snprintf(
                    lightsDesc + off, sizeof(lightsDesc) - off, "%s%s%s%d秒",
                    i ? " + " : "", cn[(int)l.color], dn[(int)l.dir], l.seconds
                );
            }
        }
        const char* speedSrc = (liveSomeipSpeedKmh >= 0 && (monoMs() - liveSomeipSpeedMs) <= 6000)
                               ? "SOME/IP"
                               : (hudState.currentSpeedKmh >= 0 ? "AmapBall" : "none");
        const char* ambState = computeAmbientTarget();
        // Sanitize `savedAmbientJson` into single-quoted payload for embedding inside `status` JSON
        std::string safeSavedAmb;
        for (char c : savedAmbientJson) {
            if (c == '"') safeSavedAmb.push_back('\'');
            else if (c != '\n' && c != '\r' && c != '\\') safeSavedAmb.push_back(c);
        }
        char buf[2560];
        std::snprintf(
            buf, sizeof(buf),
            "{\"ev\":\"status\",\"version\":\"0.8.4\",\"enabled\":%s,\"show_turn\":%s,"
            "\"show_light\":%s,\"show_cam\":%s,\"show_overspeed\":%s,\"show_tach\":%s,\"show_pedals\":%s,\"show_temps\":%s,"
            "\"ambient_sync\":%s,\"ambient_state\":\"%s\",\"saved_ambient\":\"%s\",\"hud_blocked\":%s,\"offset_x\":%d,\"offset_y\":%d,\"fps\":%d,"
            "\"capture_mode\":\"%s\",\"cid_res\":\"%dx%d\",\"reverse\":%s,\"hud_connected\":%s,\"hud_target\":\"%s\","
            "\"scene\":\"%s\",\"turn_dist\":%d,\"lights\":\"%s\",\"cam_limit\":%d,\"cam_dist\":%d,"
            "\"int_active\":%s,\"int_avg\":%d,\"int_rem\":%d,\"ball_over\":%s,"
            "\"car_speed\":%d,\"speed_src\":\"%s\",\"rpm\":%d,\"gear\":\"%s\",\"throttle\":%d,\"brake\":%d,\"autohold\":%s,\"oil_c\":%d,\"coolant_c\":%d,\"lat_mg\":%d,\"lon_mg\":%d,\"overspeed\":%s,"
            "\"lanes\":%zu,\"frames\":%llu,\"vision_ms\":%.2f,"
            "\"anon_mb\":%.1f,\"cpu_pct\":%.1f,\"sys_avail_mb\":%.0f,\"paused\":%s}",
            cfg.enabled ? "true" : "false",
            cfg.showTurnAndLanes ? "true" : "false",
            cfg.showTrafficLight ? "true" : "false",
            cfg.showSpeedCamera ? "true" : "false",
            cfg.showOverspeedFlash ? "true" : "false",
            cfg.showTachAndGear ? "true" : "false",
            cfg.showPedals ? "true" : "false",
            cfg.showTemps ? "true" : "false",
            cfg.ambientSync ? "true" : "false",
            ambState,
            safeSavedAmb.c_str(),
            hudBlocked ? "true" : "false",
            cfg.offsetX, cfg.offsetY, cardsInstalled ? 2 : std::min(4, cfg.captureFps),
            grabber.modeName(), grabber.detectedRawW(), grabber.detectedRawH(),
            reverse ? "true" : "false",
            hudClient.isConnected() ? "true" : "false",
            hudClient.hudTargetState().c_str(),
            sceneNames[(int)hudState.mode],
            hudState.turnDistanceMeters,
            lightsDesc,
            hudState.speedLimit.active ? hudState.speedLimit.limitKmh : 0,
            hudState.speedLimit.active ? hudState.speedLimit.distanceMeters : -1,
            hudState.intervalSpeed.active ? "true" : "false",
            hudState.intervalSpeed.active ? hudState.intervalSpeed.avgSpeedKmh : -1,
            hudState.intervalSpeed.active ? hudState.intervalSpeed.remainingMeters : -1,
            hudState.speedBallOverspeed ? "true" : "false",
            hudState.currentSpeedKmh,
            speedSrc,
            getFreshSomeipRpm(monoMs()),
            (liveSomeipGear[0] != '\0' && (monoMs() - liveSomeipGearMs) <= 60000) ? liveSomeipGear : "",
            getFreshSomeipThrottle(monoMs()),
            getFreshSomeipBrake(monoMs()),
            getFreshSomeipAutoHold(monoMs()) ? "true" : "false",
            getFreshSomeipOilTemp(monoMs()),
            getFreshSomeipCoolantTemp(monoMs()),
            getFreshSomeipLatMg(monoMs()),
            getFreshSomeipLonMg(monoMs()),
            (hudState.overspeedCamera && cfg.showOverspeedFlash) ? "true" : "false",
            hudState.laneBar.lanes.size(),
            (unsigned long long)framesProcessed,
            lastVisionMs,
            health.selfAnonMb, health.cpuPct1Core, health.sysAvailMb,
            lowMemPaused ? "true" : "false"
        );
        return std::string(buf);
    };

    LaneBarResult lastTurnLanes;
    int64_t lastTurnSeenMs = 0;
    bool running = false;
    int64_t lastFrameMs = 0;
    auto clearDisplay = [&]() {
        hudClient.updateHudLayer(false, nullptr, 800, 480);
        tracker.reset();
        lastRaw = {};
        lastTurn = {};
        lastTurnLanes = {};
        lastFrameMs = 0;
        hudState = {};
        lastBroadcastAmbient = "restore";
        ctl.broadcast(buildStatusJson());
    };
    while (!gStop.load()) {
        int64_t now = monoMs();
        if (cfg.enabled && ctl.connected()) hudClient.tick(now);
        else if (hudClient.hudTargetState() != "disconnected") hudClient.closeSocket();

        // 1. Watchdog check every 1000ms (zero false positives)
        const bool heartbeat = now - lastWatchdogMs >= 1000;
        if (heartbeat) {
            lastWatchdogMs = now;
            health = guard.sample(grabber.childPid(), now);

            if (health.selfAnonMb > 160.0) {
                if (++anonBreachStreak >= 3) {
                    std::fprintf(stderr, "Resource guard stop: RssAnon %.1f MB > 160 MB\n", health.selfAnonMb);
                    hudClient.updateHudLayer(false, nullptr, 800, 480);
                    grabber.stop();
                    return 99;
                }
            } else {
                anonBreachStreak = 0;
            }

            if (health.cpuPct1Core > 65.0) {
                if (++cpuBreachStreak >= 10) {
                    std::fprintf(stderr, "Resource guard stop: CPU %.1f%% > 65%% for 10s\n", health.cpuPct1Core);
                    hudClient.updateHudLayer(false, nullptr, 800, 480);
                    grabber.stop();
                    return 99;
                }
            } else {
                cpuBreachStreak = 0;
            }

            if (health.sysAvailMb < 100.0) {
                hudClient.updateHudLayer(false, nullptr, 800, 480);
                grabber.stop();
                return 99;
            } else if (health.sysAvailMb < 200.0) {
                lowMemPaused = true;
            } else if (lowMemPaused && health.sysAvailMb >= 260.0) {
                lowMemPaused = false;
            }
        }

        // 2. Poll HMI control socket (lazy `buildStatusJson` — zero per-tick formatting overhead!)
        bool cfgDirty = false;
        bool statusRequested = false;
        bool powertrainChanged = false;
        ctl.pollClients(buildStatusJson, [&](const std::string& line) {
            std::string cmd = getJsonStr(line, "cmd");
            if (cmd == "toggle_enabled") { cfg.enabled = !cfg.enabled; cfgDirty = true; }
            else if (cmd == "toggle_turn") { cfg.showTurnAndLanes = !cfg.showTurnAndLanes; cfgDirty = true; }
            else if (cmd == "toggle_light") { cfg.showTrafficLight = !cfg.showTrafficLight; cfgDirty = true; }
            else if (cmd == "toggle_cam") { cfg.showSpeedCamera = !cfg.showSpeedCamera; cfgDirty = true; }
            else if (cmd == "toggle_overspeed") { cfg.showOverspeedFlash = !cfg.showOverspeedFlash; cfgDirty = true; }
            else if (cmd == "toggle_tach") { cfg.showTachAndGear = !cfg.showTachAndGear; cfgDirty = true; powertrainChanged = true; }
            else if (cmd == "toggle_pedals") { cfg.showPedals = !cfg.showPedals; cfgDirty = true; powertrainChanged = true; }
            else if (cmd == "toggle_temps") { cfg.showTemps = !cfg.showTemps; cfgDirty = true; powertrainChanged = true; }
            else if (cmd == "toggle_ambient") { cfg.ambientSync = !cfg.ambientSync; cfgDirty = true; }
            else if (cmd == "save_ambient") {
                std::string data = getJsonStr(line, "data");
                if (!data.empty() && data.size() < 900 && data != savedAmbientJson) {
                    savedAmbientJson = data;
                    std::string tmp = ambientBackupPath + ".tmp";
                    if (FILE* f = std::fopen(tmp.c_str(), "wb")) {
                        std::fwrite(savedAmbientJson.data(), 1, savedAmbientJson.size(), f);
                        std::fflush(f);
                        ::fsync(::fileno(f));
                        std::fclose(f);
                        std::rename(tmp.c_str(), ambientBackupPath.c_str());
                    }
                }
            }
            else if (cmd == "clear_ambient") {
                savedAmbientJson.clear();
                ::unlink(ambientBackupPath.c_str());
            }
            else if (cmd == "reverse") {
                reverseSignal = getJsonBool(line, "active", false);
                reverseSignalMs = now;
            }
            else if (cmd == "car_speed") {
                int sp = getJsonInt(line, "kmh", -1);
                if (sp >= 0 && sp <= 330) {
                    liveSomeipSpeedKmh = sp;
                    liveSomeipSpeedMs = now;
                }
            }
            else if (cmd == "powertrain") {
                int rp = getJsonInt(line, "rpm", -1);
                if (rp >= 0 && rp <= 9000) {
                    if (rp != liveSomeipRpm || liveSomeipRpm < 0) powertrainChanged = true;
                    liveSomeipRpm = rp;
                    liveSomeipRpmMs = now;
                }
                std::string gr = getJsonStr(line, "gear");
                if (!gr.empty() && gr.size() <= 4) {
                    if (gr != liveSomeipGear) powertrainChanged = true;
                    std::snprintf(liveSomeipGear, sizeof(liveSomeipGear), "%s", gr.c_str());
                    liveSomeipGearMs = now;
                }
                int th = getJsonInt(line, "thr", -1);
                if (th >= 0 && th <= 100) {
                    if (th != liveSomeipThrottlePct || liveSomeipThrottlePct < 0) powertrainChanged = true;
                    liveSomeipThrottlePct = th;
                    liveSomeipThrottleMs = now;
                }
                int br = getJsonInt(line, "brk", -1);
                if (br >= 0 && br <= 100) {
                    if (std::abs(br - liveSomeipBrakePct) >= 2 || liveSomeipBrakePct < 0) powertrainChanged = true;
                    liveSomeipBrakePct = br;
                    liveSomeipBrakeMs = now;
                }
                int ah = getJsonInt(line, "autohold", -1);
                if (ah == 0 || ah == 1) {
                    bool ahBool = (ah == 1);
                    if (ahBool != liveSomeipAutoHold || liveSomeipAutoHoldMs == 0) powertrainChanged = true;
                    liveSomeipAutoHold = ahBool;
                    liveSomeipAutoHoldMs = now;
                }
                int oil = getJsonInt(line, "oil_c", -999);
                if (oil >= -48 && oil <= 195) {
                    if (oil != liveSomeipOilTempC) powertrainChanged = true;
                    liveSomeipOilTempC = oil;
                    liveSomeipOilTempMs = now;
                }
                int wat = getJsonInt(line, "coolant_c", -999);
                if (wat >= -48 && wat <= 165) {
                    if (wat != liveSomeipCoolantTempC) powertrainChanged = true;
                    liveSomeipCoolantTempC = wat;
                    liveSomeipCoolantTempMs = now;
                }
                int latMg = getJsonInt(line, "lat_mg", -9999);
                if (latMg >= -3000 && latMg <= 3000) {
                    if (std::abs(latMg - liveSomeipLatMg) >= 15 || liveSomeipLatMg <= -9000) powertrainChanged = true;
                    liveSomeipLatMg = latMg;
                    liveSomeipLatMgMs = now;
                }
                int lonMg = getJsonInt(line, "lon_mg", -9999);
                if (lonMg >= -3000 && lonMg <= 3000) {
                    if (std::abs(lonMg - liveSomeipLonMg) >= 15 || liveSomeipLonMg <= -9000) powertrainChanged = true;
                    liveSomeipLonMg = lonMg;
                    liveSomeipLonMgMs = now;
                }
            }
            else if (cmd == "set_offset") {
                cfg.offsetX = std::clamp(getJsonInt(line, "offset_x", cfg.offsetX), -180, 180);
                cfg.offsetY = std::clamp(getJsonInt(line, "offset_y", cfg.offsetY), -120, 120);
                cfgDirty = true;
            } else if (cmd == "status") {
                statusRequested = true;
            }
        });
        if (cfgDirty) saveConfig(configPath, cfg);
        const bool ready = cfg.enabled && ctl.connected() && hudClient.isConnected() && !lowMemPaused;
        if (!ready) {
            nextCheckMs = 0;
            hudBlocked = false;
        } else if (now >= nextCheckMs) {
            std::ifstream status("/run/cluster-render/status.txt");
            hudBlocked = hud_policy::redlineHeld("/dev/shm/mgu-hud", std::time(nullptr)) ||
                         hud_policy::occupied(status);
            cardsInstalled = ::access("/var/opt/carplay-cards-pro/current/dashboard_cards.js", F_OK) == 0;
            nextCheckMs = now + 500;
        }
        // The dedicated signal also reaches us when telemetry is disabled.
        // Older controls only send gear in their powertrain samples.
        reverse = reverseSignalMs && now - reverseSignalMs <= 5000
            ? reverseSignal : liveSomeipGear[0] == 'R' && now - liveSomeipGearMs <= 60000;
        const bool active = ready && !hudBlocked && !reverse;
        if (!active && running) {
            grabber.stop();
            clearDisplay();
        } else if (statusRequested || cfgDirty || active != running || heartbeat) {
            ctl.broadcast(buildStatusJson());
        }
        running = active;
        if (!active) {
            ::usleep(100000);
            continue;
        }

        // Cold-boot grace period: never invoke `winston-grabber` during the first 35s of MGU boot while
        // `winston.service` (Weston DRM/APIX3 link training & startup animation) is initializing!
        if (readBootUptimeSec() < 35.0) {
            ::usleep(250000);
            continue;
        }

        // Share capture bandwidth with Cards Pro during navigation.
        bool activeNavScene = (hudState.mode == SceneMode::AmapNavigating || hudState.mode == SceneMode::AmapCruise);
        bool gotNewFrame = grabber.pollFrame(cfg.captureFps, cardsInstalled, activeNavScene, rgba1920, now);
        if (gotNewFrame) lastFrameMs = now;
        else if (lastFrameMs && now - lastFrameMs > 1600) clearDisplay();
        bool needHudRender = cfgDirty;

        int extSpeed = getFreshSomeipSpeed(now);
        if (gotNewFrame && rgba1920.size() == (size_t)1920 * 720 * 4) {
            lastRaw = detector.analyzeRGBA(rgba1920.data(), 1920, 720, extSpeed >= 0);
            if (lastRaw.mode != SceneMode::NotAmap) {
                grabber.setSwapRB(grabber.detectedSwap(), true);
            } else if (!grabber.isSwapLocked() && lastRaw.elapsedMicros >= 10.0) {
                // `elapsedMicros >= 10us` means `hasCarPlayLeftDock` passed (CarPlay is on screen!),
                // so test R<->B swapped buffer once in case a future firmware outputs RGBA instead of BGRA!
                std::vector<uint8_t> altRgba = rgba1920;
                for (size_t i = 0; i < altRgba.size(); i += 4) std::swap(altRgba[i], altRgba[i + 2]);
                FramePerception altFp = detector.analyzeRGBA(altRgba.data(), 1920, 720);
                if (altFp.mode != SceneMode::NotAmap) {
                    grabber.setSwapRB(!grabber.detectedSwap(), true);
                    rgba1920.swap(altRgba);
                    lastRaw = std::move(altFp);
                }
            }
            lastVisionMs = lastRaw.elapsedMicros / 1000.0;
            hudState = tracker.update(lastRaw, now, extSpeed, true);
            fillFreshPowertrain(hudState, now);
            if (hudState.mode == SceneMode::AmapNavigating && cfg.showTurnAndLanes) {
                auto extracted = HudCanvasRenderer::extractTurnCardFromAmap(rgba1920.data(), 1920, 720, hudState.mode, &lastRaw);
                if (extracted.active) {
                    lastTurn = std::move(extracted);
                    lastTurnLanes = hudState.laneBar;
                    lastTurnSeenMs = now;
                } else if (lastTurn.active && (now - lastTurnSeenMs) <= 2800) {
                    // Hold BOTH the previous crisp turn card AND its matching lane bar across up to 2.8s slide animations (`f826..836`, `f636`, `f724`)!
                    if (!hudState.laneBar.active && lastTurnLanes.active) {
                        hudState.laneBar = lastTurnLanes;
                    }
                } else {
                    lastTurn = {};
                    lastTurnLanes = {};
                }
            } else {
                lastTurn = {};
                lastTurnLanes = {};
            }
            framesProcessed++;
            needHudRender = true;
            lastTick1HzMs = now;
            lastFlashTickMs = now;
        } else if (hudState.visible) {
            // 12.5 Hz (80ms) smooth breathing red flash animation ONLY while `< 400m` camera overspeed is active!
            bool wasOverspeed = hudState.overspeedCamera;
            bool wasBallOver  = hudState.speedBallOverspeed;
            if ((wasOverspeed && cfg.showOverspeedFlash && (now - lastFlashTickMs) >= 80) ||
                (!hudState.lights.empty() && (now - lastTick1HzMs) >= 250) ||
                ((hudState.speedLimit.active || hudState.intervalSpeed.active || hudState.roadLimitKmh > 0) &&
                 extSpeed >= 0 && (now - lastFlashTickMs) >= 120)) {
                hudState = tracker.update(lastRaw, now, extSpeed, false);
                fillFreshPowertrain(hudState, now);
                if (hudState.overspeedCamera != wasOverspeed || hudState.speedBallOverspeed != wasBallOver ||
                    hudState.overspeedCamera || !hudState.lights.empty()) {
                    needHudRender = true;
                }
                lastFlashTickMs = now;
                if ((now - lastTick1HzMs) >= 250) lastTick1HzMs = now;
            }
        }

        // Always render powertrain/pedals telemetry (`ZONE C`) on HUD whenever enabled and fresh SOME/IP data is present,
        // EVEN when CarPlay Amap is NOT on screen (`!hudState.visible`, e.g. BMW home screen / Apple Music / Cruise)!
        if (powertrainChanged && (cfg.showTachAndGear || cfg.showPedals || cfg.showTemps)) {
            fillFreshPowertrain(hudState, now);
            needHudRender = true;
        }

        if (needHudRender) {
            HudLayoutConfig lcfg;
            lcfg.offsetX = cfg.offsetX;
            lcfg.offsetY = cfg.offsetY;
            lcfg.showTurnAndLanes   = cfg.showTurnAndLanes;
            lcfg.showTrafficLight   = cfg.showTrafficLight;
            lcfg.showSpeedCamera    = cfg.showSpeedCamera;
            lcfg.showOverspeedFlash = cfg.showOverspeedFlash;
            lcfg.showTachAndGear    = cfg.showTachAndGear;
            lcfg.showPedals         = cfg.showPedals;
            lcfg.showTemps          = cfg.showTemps;

            HudDisplayState renderState = hudState;
            fillFreshPowertrain(renderState, now);
            bool hasActiveTelemetry = (lcfg.showTachAndGear && (renderState.gearText[0] != '\0' || renderState.engineRpm >= 0)) ||
                                      (lcfg.showPedals && (renderState.throttlePct >= 0 || renderState.autoHoldActive)) ||
                                      (lcfg.showTemps && (renderState.oilTempC > -100 || renderState.coolantTempC > -100));
            if (!renderState.visible && !hasActiveTelemetry) {
                hudClient.updateHudLayer(false, nullptr, 800, 480);
            } else {
                HudCanvasRenderer::renderHud800x480(renderState, lastTurn, lcfg, hud800);
                // Check if any pixel in `hud800` is non-transparent (`alpha > 0`) via 32-bit word scan:
                bool anyVisiblePx = false;
                const uint32_t* p32 = reinterpret_cast<const uint32_t*>(hud800.data());
                size_t npx = hud800.size() / 4;
                for (size_t i = 0; i < npx; ++i) {
                    if (p32[i] >= 0x01000000u) { anyVisiblePx = true; break; }
                }
                hudClient.updateHudLayer(anyVisiblePx, hud800.data(), 800, 480, true);
            }
            const char* curAmb = computeAmbientTarget();
            if (framesProcessed % 4 == 0 || lastBroadcastAmbient != curAmb) {
                lastBroadcastAmbient = curAmb;
                ctl.broadcast(buildStatusJson());
            }
        }


        ::usleep(15000);
    }

    hudClient.updateHudLayer(false, nullptr, 800, 480);
    grabber.stop();
    return 0;
}
