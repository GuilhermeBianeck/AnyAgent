class Anyagent < Formula
  desc "Multi-machine MCP & verified git-worktree agent mesh for Claude Code & Cursor"
  homepage "https://github.com/GuilhermeBianeck/AnyAgent"
  version "1.1.0"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-darwin-arm64.tar.gz"
      sha256 "4fbd52fc1911b20002ac64c0c6de845e6f013e780b612a53660e92018e15c105"
    else
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-darwin-x64.tar.gz"
      sha256 "0b7689bb8beb8746afa32b726158424deaa347db0ccea926b667bece7664a471"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-linux-arm64.tar.gz"
      sha256 "ab2553e0d19895d0d22b4937ae00e7bc755bc30b52914d03ad79273f82c24fcf"
    else
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-linux-x64.tar.gz"
      sha256 "45de0d7081fab37434ca4c569cc44d6cb148d594bd43c562e241f34730c802b6"
    end
  end

  def install
    binary = if File.exist?("anyagent")
      "anyagent"
    else
      Dir["anyagent-*"].first || "anyagent"
    end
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

      Pair a remote worker in one step (self-authorizing single-use Join URI):
        anyagent ctl pair
        anyagent worker join anyagent://join/<token> --recipe ollama,codex
    EOS
  end

  test do
    assert_match "anyagent", shell_output("#{bin}/anyagent --version")
  end
end
