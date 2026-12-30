class AnyagentWorkerLite < Formula
  desc "Lightweight <3 MB RSS native Rust worker for AnyAgent"
  homepage "https://github.com/GuilhermeBianeck/AnyAgent"
  version "1.1.0"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-worker-lite-darwin-arm64.tar.gz"
      sha256 "13d78df397852e3b4a2e874192117593202328ecee5c963c53b10b49f5a8f523"
    else
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-worker-lite-darwin-x64.tar.gz"
      sha256 "fd33f4a146053cc3e5313f9108598fdc0a3d03ee20a1fef33be023019677d645"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-worker-lite-linux-arm64.tar.gz"
      sha256 "e2c8af0358a957de5b4602a2b7fd3193cb362f7ed8816639eca18b1f6c6617cf"
    else
      url "https://github.com/GuilhermeBianeck/AnyAgent/releases/download/v#{version}/anyagent-worker-lite-linux-x64.tar.gz"
      sha256 "75b194d6bc7051f7bf89456d76a8c75403637de6fa256442720200a4cef19fd2"
    end
  end

  def install
    bin.install "anyagent-worker-lite"
  end

  test do
    assert_match "anyagent-worker-lite", shell_output("#{bin}/anyagent-worker-lite --help 2>&1", 0)
  end
end
