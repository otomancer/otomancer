// The spike's CLAP plugin (an instrument that makes no sound), built twice: SPIKE_HELPER=0 puts the webview in the host's process,
// SPIKE_HELPER=1 puts it in wv2spike-helper.exe. Two different identities, neither is the Otomancer Plugin's. Throwaway.
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include <clap/clap.h>

#include <algorithm>
#include <atomic>
#include <cstring>
#include <memory>
#include <string>

#include "protocol.h"
#include "spike_view.h"

#ifndef SPIKE_HELPER
#error "SPIKE_HELPER must be 0 (in-process) or 1 (helper process)"
#endif

extern "C" IMAGE_DOS_HEADER __ImageBase;

namespace {

#if SPIKE_HELPER
constexpr const char* kId = "app.otomancer.spike.webview2-helper";
constexpr const char* kName = "Otomancer WV2 Spike (helper process)";
constexpr const char* kModel = "helper process";
#else
constexpr const char* kId = "app.otomancer.spike.webview2-inproc";
constexpr const char* kName = "Otomancer WV2 Spike (in-process)";
constexpr const char* kModel = "in-process";
#endif

std::atomic<int> g_instances{0};
constexpr DWORD kHelperEndMs = 5000;
constexpr uint32_t kMinW = 320, kMinH = 240, kStartW = 640, kStartH = 480;

std::wstring moduleDirectory() {
  wchar_t path[MAX_PATH] = {};
  HMODULE self = nullptr;
  GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, reinterpret_cast<LPCWSTR>(&moduleDirectory), &self);
  GetModuleFileNameW(self, path, MAX_PATH);
  std::wstring p = path;
  return p.substr(0, p.find_last_of(L'\\') + 1);
}

// The helper process of one instance: started when the host gives its window, told by lines on stdin, ended by closing the pipe.
class HelperProcess {
 public:
  bool start(HWND parent, int instance, uint32_t w, uint32_t h) {
    SECURITY_ATTRIBUTES sa = {sizeof sa, nullptr, TRUE};
    HANDLE readEnd = nullptr;
    if (!CreatePipe(&readEnd, &pipe_, &sa, 0)) return false;
    SetHandleInformation(pipe_, HANDLE_FLAG_INHERIT, 0);  // only the helper's end is inherited
    HANDLE nul = CreateFileW(L"NUL", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, nullptr);
    const std::wstring exe = moduleDirectory() + L"wv2spike-helper.exe";
    std::wstring cmd = L"\"" + exe + L"\" --parent " + std::to_wstring(reinterpret_cast<uintptr_t>(parent)) + L" --instance " +
                       std::to_wstring(instance) + L" --width " + std::to_wstring(w) + L" --height " + std::to_wstring(h);
    // Only these two handles are inherited: the DAW's other inheritable handles stay with the DAW.
    HANDLE inherit[2] = {readEnd, nul};
    SIZE_T listSize = 0;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &listSize);
    std::unique_ptr<char[]> listMemory(new char[listSize]);
    auto* list = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(listMemory.get());
    bool listOk = InitializeProcThreadAttributeList(list, 1, 0, &listSize) &&
                  UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherit, sizeof inherit, nullptr, nullptr);
    STARTUPINFOEXW si = {};
    si.StartupInfo.cb = sizeof si;
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.StartupInfo.hStdInput = readEnd;
    si.StartupInfo.hStdOutput = si.StartupInfo.hStdError = nul;
    si.lpAttributeList = list;
    PROCESS_INFORMATION pi = {};
    const BOOL ok = listOk && CreateProcessW(exe.c_str(), cmd.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT,
                                             nullptr, nullptr, &si.StartupInfo, &pi);
    const DWORD error = GetLastError();
    if (listOk) DeleteProcThreadAttributeList(list);
    CloseHandle(readEnd);
    CloseHandle(nul);
    if (!ok) {
      wv2spike::spikeLog("plugin: could not start " + std::string(exe.begin(), exe.end()) + ", error " + std::to_string(error));
      CloseHandle(pipe_);
      pipe_ = nullptr;
      return false;
    }
    CloseHandle(pi.hThread);
    process_ = pi.hProcess;
    wv2spike::spikeLog("plugin: started the helper, pid " + std::to_string(pi.dwProcessId));
    return true;
  }
  void send(const std::string& line) {
    DWORD n = 0;
    if (pipe_) WriteFile(pipe_, line.data(), static_cast<DWORD>(line.size()), &n, nullptr);
  }
  ~HelperProcess() {
    send("quit\n");
    if (pipe_) CloseHandle(pipe_);
    if (!process_) return;
    // The helper destroys a child window of the host's window, which needs this thread: wait without blocking it. MsgWait... wakes for
    // the messages other threads send to this one while it waits (WM_PARENTNOTIFY and the like), and PeekMessageW answers them, so a healthy helper ends at once.
    const DWORD started = GetTickCount();
    DWORD result = WAIT_TIMEOUT;
    for (;;) {
      const DWORD spent = GetTickCount() - started;
      if (spent >= kHelperEndMs) break;
      result = MsgWaitForMultipleObjectsEx(1, &process_, kHelperEndMs - spent, QS_SENDMESSAGE, 0);
      if (result != WAIT_OBJECT_0 + 1) break;  // the process ended, or the time is up
      // The wait only says that a message was sent to this thread; the message is answered by a call that looks at the queue.
      MSG ignored;
      PeekMessageW(&ignored, nullptr, 0, 0, PM_NOREMOVE | PM_QS_SENDMESSAGE);
    }
    if (result == WAIT_OBJECT_0) {
      wv2spike::spikeLog("plugin: the helper ended by itself after " + std::to_string(GetTickCount() - started) + " ms");
    } else {
      // A real hang of the helper, not of the plugin: this line is the evidence. Only the process this object started, by its handle.
      wv2spike::spikeLog("plugin: HELPER DID NOT END within " + std::to_string(kHelperEndMs) + " ms of quit: terminating it");
      TerminateProcess(process_, 1);
    }
    CloseHandle(process_);
  }

 private:
  HANDLE pipe_ = nullptr;
  HANDLE process_ = nullptr;
};

struct Spike {
  clap_plugin plugin;
  const clap_host* host;
  int instance;
  uint32_t width = kStartW, height = kStartH;
  bool created = false;
#if SPIKE_HELPER
  std::unique_ptr<HelperProcess> helper;
#else
  std::unique_ptr<wv2spike::SpikeView> view;
#endif
};
Spike* self(const clap_plugin* p) { return static_cast<Spike*>(p->plugin_data); }

// The window ----------------------------------------------------------------------------------------------------------------------
bool guiSupported(const clap_plugin*, const char* api, bool floating) { return !floating && std::strcmp(api, CLAP_WINDOW_API_WIN32) == 0; }
bool guiPreferred(const clap_plugin*, const char** api, bool* floating) { *api = CLAP_WINDOW_API_WIN32; *floating = false; return true; }
bool guiCreate(const clap_plugin* p, const char* api, bool floating) {
  if (!guiSupported(p, api, floating)) return false;
  wv2spike::spikeLog(std::string("gui create, instance ") + std::to_string(self(p)->instance));
  self(p)->created = true;
#if !SPIKE_HELPER
  self(p)->view = std::make_unique<wv2spike::SpikeView>(kModel, self(p)->instance);
#endif
  return true;
}
void guiDestroy(const clap_plugin* p) {
  wv2spike::spikeLog("gui destroy");
#if SPIKE_HELPER
  self(p)->helper.reset();
#else
  self(p)->view.reset();
#endif
  self(p)->created = false;
}
bool guiScale(const clap_plugin*, double) { return true; }
bool guiGetSize(const clap_plugin* p, uint32_t* w, uint32_t* h) { *w = self(p)->width; *h = self(p)->height; return true; }
bool guiCanResize(const clap_plugin*) { return true; }
bool guiHints(const clap_plugin*, clap_gui_resize_hints_t* hints) {
  hints->can_resize_horizontally = hints->can_resize_vertically = true;
  hints->preserve_aspect_ratio = false;
  return true;
}
bool guiAdjust(const clap_plugin*, uint32_t* w, uint32_t* h) { *w = std::max(*w, kMinW); *h = std::max(*h, kMinH); return true; }
bool guiSetSize(const clap_plugin* p, uint32_t w, uint32_t h) {
  Spike* s = self(p);
  s->width = std::max(w, kMinW);
  s->height = std::max(h, kMinH);
#if SPIKE_HELPER
  if (s->helper) s->helper->send(wv2spike::formatSize(static_cast<int>(s->width), static_cast<int>(s->height)));
#else
  if (s->view) s->view->resize(static_cast<int>(s->width), static_cast<int>(s->height));
#endif
  return true;
}
bool guiSetParent(const clap_plugin* p, const clap_window* window) {
  Spike* s = self(p);
  if (!s->created || !window || std::strcmp(window->api, CLAP_WINDOW_API_WIN32) != 0) return false;
  HWND parent = static_cast<HWND>(window->win32);
  wv2spike::spikeLog("gui set_parent " + std::to_string(reinterpret_cast<uintptr_t>(parent)));
#if SPIKE_HELPER
  s->helper = std::make_unique<HelperProcess>();
  return s->helper->start(parent, s->instance, s->width, s->height);
#else
  s->view->attach(parent, static_cast<int>(s->width), static_cast<int>(s->height));
  return true;
#endif
}
bool guiTransient(const clap_plugin*, const clap_window*) { return false; }
void guiTitle(const clap_plugin*, const char*) {}
bool guiShow(const clap_plugin* p) {
#if SPIKE_HELPER
  if (self(p)->helper) self(p)->helper->send("show\n");
#else
  if (self(p)->view) self(p)->view->setVisible(true);
#endif
  return true;
}
bool guiHide(const clap_plugin* p) {
#if SPIKE_HELPER
  if (self(p)->helper) self(p)->helper->send("hide\n");
#else
  if (self(p)->view) self(p)->view->setVisible(false);
#endif
  return true;
}
const clap_plugin_gui gui = {guiSupported, guiPreferred, guiCreate, guiDestroy, guiScale, guiGetSize, guiCanResize,
                             guiHints, guiAdjust, guiSetSize, guiSetParent, guiTransient, guiTitle, guiShow, guiHide};

// Ports: no input, one stereo output, notes in. The plugin is silent. ---------------------------------------------------------------
uint32_t audioCount(const clap_plugin*, bool isInput) { return isInput ? 0 : 1; }
bool audioInfo(const clap_plugin*, uint32_t index, bool isInput, clap_audio_port_info* info) {
  if (isInput || index != 0) return false;
  info->id = 0;
  std::strcpy(info->name, "main");
  info->channel_count = 2;
  info->flags = CLAP_AUDIO_PORT_IS_MAIN;
  info->port_type = CLAP_PORT_STEREO;
  info->in_place_pair = CLAP_INVALID_ID;
  return true;
}
const clap_plugin_audio_ports audioPorts = {audioCount, audioInfo};
uint32_t noteCount(const clap_plugin*, bool isInput) { return isInput ? 1 : 0; }
bool noteInfo(const clap_plugin*, uint32_t index, bool isInput, clap_note_port_info* info) {
  if (!isInput || index != 0) return false;
  info->id = 0;
  info->supported_dialects = CLAP_NOTE_DIALECT_CLAP | CLAP_NOTE_DIALECT_MIDI;
  info->preferred_dialect = CLAP_NOTE_DIALECT_CLAP;
  std::strcpy(info->name, "notes");
  return true;
}
const clap_plugin_note_ports notePorts = {noteCount, noteInfo};

// The plugin -----------------------------------------------------------------------------------------------------------------------
bool init(const clap_plugin*) { return true; }
void destroy(const clap_plugin* p) { delete self(p); }
bool activate(const clap_plugin*, double, uint32_t, uint32_t) { return true; }
void deactivate(const clap_plugin*) {}
bool startProcessing(const clap_plugin*) { return true; }
void stopProcessing(const clap_plugin*) {}
void reset(const clap_plugin*) {}
clap_process_status process(const clap_plugin*, const clap_process* pr) {
  for (uint32_t o = 0; o < pr->audio_outputs_count; ++o)
    for (uint32_t c = 0; c < pr->audio_outputs[o].channel_count; ++c)
      if (pr->audio_outputs[o].data32) std::memset(pr->audio_outputs[o].data32[c], 0, pr->frames_count * sizeof(float));
  return CLAP_PROCESS_CONTINUE;
}
const void* getExtension(const clap_plugin*, const char* id) {
  if (!std::strcmp(id, CLAP_EXT_GUI)) return &gui;
  if (!std::strcmp(id, CLAP_EXT_AUDIO_PORTS)) return &audioPorts;
  if (!std::strcmp(id, CLAP_EXT_NOTE_PORTS)) return &notePorts;
  return nullptr;
}
void onMainThread(const clap_plugin*) {}

const char* const kFeatures[] = {CLAP_PLUGIN_FEATURE_INSTRUMENT, CLAP_PLUGIN_FEATURE_SYNTHESIZER, CLAP_PLUGIN_FEATURE_STEREO, nullptr};
const clap_plugin_descriptor descriptor = {CLAP_VERSION, kId, kName, "Otomancer spike (throwaway)", "https://otomancer.app", "", "",
                                           "0.0.1", "A WebView2 window experiment. Makes no sound. Not the Otomancer Plugin.", kFeatures};

const clap_plugin* createPlugin(const clap_host* host) {
  auto* s = new Spike;
  s->plugin = {&descriptor, s, init, destroy, activate, deactivate, startProcessing, stopProcessing, reset, process, getExtension, onMainThread};
  s->host = host;
  s->instance = ++g_instances;
  return &s->plugin;
}

uint32_t factoryCount(const clap_plugin_factory*) { return 1; }
const clap_plugin_descriptor* factoryDescriptor(const clap_plugin_factory*, uint32_t i) { return i == 0 ? &descriptor : nullptr; }
const clap_plugin* factoryCreate(const clap_plugin_factory*, const clap_host* host, const char* id) {
  return std::strcmp(id, kId) == 0 ? createPlugin(host) : nullptr;
}
const clap_plugin_factory factory = {factoryCount, factoryDescriptor, factoryCreate};

}  // namespace

extern "C" {
bool spike_entry_init(const char*) { return true; }
void spike_entry_deinit(void) {}
const void* spike_entry_get_factory(const char* id) { return std::strcmp(id, CLAP_PLUGIN_FACTORY_ID) == 0 ? &factory : nullptr; }
}
