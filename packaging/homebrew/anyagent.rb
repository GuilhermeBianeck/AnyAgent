class Anyagent < Formula
  desc "Self-hosted, privacy-first, model-agnostic MCP & A2A bridge for distributed agents"
  homepage "https://github.com/GuilhermeBianeck/AnyAgent"
  version "1.0.0"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-darwin-arm64"
      sha256 "REPLACE_WITH_DARWIN_ARM64_SHA256"
    else
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-darwin-x64"
      sha256 "REPLACE_WITH_DARWIN_X64_SHA256"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-linux-arm64"
      sha256 "REPLACE_WITH_LINUX_ARM64_SHA256"
    else
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-linux-x64"
      sha256 "REPLACE_WITH_LINUX_X64_SHA256"
    end
  end

  def install
    binary = Dir["anyagent-*"].first || "anyagent"
    bin.install binary => "anyagent"
  end

  service do
    run [opt_bin/"anyagent", "hub"]
    keep_alive true
    working_dir var/"anyagent"
    environment_variables ANYAGENT_HEADLESS: "1", ANYAGENT_HUB_DIR: (var/"anyagent").to_s
    log_path var/"log/anyagent-hub.log"
    error_log_path var/"log/anyagent-hub.err.log"
  end

  def caveats
    <<~EOS
      Quick start (hub + local worker + Claude Code / Cursor MCP config):
        anyagent quickstart

      Start the Hub as a background service:
        brew services start anyagent
        # or: anyagent service install hub

      Pair a remote worker in one step (with optional recipes):
        anyagent ctl pair
        anyagent worker join anyagent://join/<token> --recipe ollama,codex
    EOS
  end

  test do
    assert_match "anyagent", shell_output("#{bin}/anyagent --version")
  end
end
