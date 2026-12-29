class Anyagent < Formula
  desc "Multi-machine MCP & verified git-worktree agent mesh for Claude Code & Cursor"
  homepage "https://github.com/GuilhermeBianeck/AnyAgent"
  version "1.1.0"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-darwin-arm64.tar.gz"
      sha256 "277d1f7cc2b8d7532676a93c79f18bd8e8ba7ec0a323b075990335e8944dfd03"
    else
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-darwin-x64.tar.gz"
      sha256 "b1831fc5fed2ab2978451f436c9f364c9ef782bb913611501af06eec8cb0bde0"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-linux-arm64.tar.gz"
      sha256 "525250ce88c6a430df0f635447ee038076b6dbbb3eab35b364ca8f477c5446c2"
    else
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-linux-x64.tar.gz"
      sha256 "6f1d6b9771d312b2895530b97c2339a30c99680f77484eea5d339c0e0e7601ee"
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
