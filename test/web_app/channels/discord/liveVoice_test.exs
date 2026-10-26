defmodule WebApp.Channels.Discord.LiveVoiceTest do
  use ExUnit.Case, async: false
  alias WebApp.Channels.Discord.{LiveVoice, VoiceFake}
  alias WebApp.Channels.Media

  setup do
    owner = self()
    clock = start_supervised!({Agent, fn -> 0 end})
    root = Path.join(System.tmp_dir!(), "liveVoice#{System.unique_integer([:positive])}")

    values = [
      discord_voice_transport: VoiceFake,
      discord_voice_service: VoiceFake,
      discord_voice_test_owner: owner,
      discord_voice_clock: fn -> Agent.get(clock, & &1) end,
      discord_voice_receiver: fn id, epoch, event ->
        send(owner, {:ingress, id, epoch, event})
        :ok
      end,
      channel_media_root: root
    ]

    previous = Map.new(values, fn {key, _} -> {key, Application.get_env(:web_app, key)} end)
    for {key, value} <- values, do: Application.put_env(:web_app, key, value)

    on_exit(fn ->
      File.rm_rf(root)

      for {key, value} <- previous do
        if value,
          do: Application.put_env(:web_app, key, value),
          else: Application.delete_env(:web_app, key)
      end
    end)

    connection = %{
      id: System.unique_integer([:positive]),
      epoch: 7,
      enabled: true,
      provider: "discord",
      allowed_sender_ids: ["42"],
      allowed_destination_ids: ["20"],
      config: %{
        "voice" => %{"guild_id" => "10", "channel_id" => "20", "participant_ids" => ["42"]}
      }
    }

    supervisor =
      start_supervised!(
        Supervisor.child_spec(
          {DynamicSupervisor,
           name: LiveVoice.supervisor_name(connection), strategy: :one_for_one, max_children: 4},
          id: :voiceSupervisor
        )
      )

    %{connection: connection, clock: clock, supervisor: supervisor}
  end

  defp join(connection) do
    assert {:ok, %{state: "joining", live_verified: false}} =
             LiveVoice.action(connection, %{"action" => "join"})

    assert_receive {:join, 7, 10, 20}
    pid = :global.whereis_name({LiveVoice, :session, connection.id, connection.epoch})
    send(pid, :tick)
    assert_receive {:status, job}
    monitor = Process.monitor(job)
    send(job, {:ready, :session1})
    assert_receive {:DOWN, ^monitor, :process, ^job, :normal}
    assert :sys.get_state(pid).session == :session1
    pid
  end

  defp listen(connection, pid) do
    assert {:ok, _} = LiveVoice.action(connection, %{"action" => "listen"})
    send(pid, :tick)
    assert_receive {:pull, pull}
    pull
  end

  defp packet(pull, seq, actor \\ 42, session \\ :session1) do
    send(pull, {:packet, {:ok, session, %{99 => actor}, {{seq, seq * 960, 99}, "opus"}}})
    assert_receive {:pull, next}
    next
  end

  test "explicit policy, action and epoch scope; no automatic recording", %{connection: c} do
    assert {:error, :voice_policy_required} =
             LiveVoice.action(%{c | config: %{}}, %{"action" => "join"})

    assert {:error, :voice_policy_required} = LiveVoice.policy(%{c | allowed_sender_ids: []})
    pid = join(c)
    refute_receive {:pull, _}
    assert {:error, :voice_already_joined} = LiveVoice.action(c, %{"action" => "join"})

    assert {:error, :voice_session_unavailable} =
             LiveVoice.action(%{c | epoch: 8}, %{"action" => "listen"})

    monitor = Process.monitor(pid)
    assert {:ok, _} = LiveVoice.action(c, %{"action" => "leave"})
    assert_receive {:leave, 7, 10}
    assert_receive {:DOWN, ^monitor, :process, ^pid, :normal}
  end

  test "attributed finalized audio goes through private Media and STT once", %{
    connection: c,
    clock: clock
  } do
    pid = join(c)
    pull = listen(c, pid)
    pull = packet(pull, 1)
    _pull = packet(pull, 2)
    refute_receive {:ingress, _, _, _}
    Agent.update(clock, fn _ -> 900 end)
    send(pid, :tick)
    assert_receive {:transcribe, job, artifact}
    assert {:ok, "OggSopusopus", _} = Media.read(artifact)
    send(job, {:text, "hello"})
    assert_receive {:ingress, id, 7, event}
    assert id == c.id

    assert %{
             kind: "voice_segment",
             actor_key: "42",
             channel_key: "20",
             guild_key: "10",
             text: "hello"
           } = event

    assert {:error, :invalid_artifact} = Media.read(artifact)
    refute_receive {:ingress, _, _, _}
  end

  test "unknown identities, overlaps and sequence gaps never become mixed speech", %{
    connection: c,
    clock: clock
  } do
    pid = join(c)
    pull = listen(c, pid)
    pull = packet(pull, 1, 999)
    pull = packet(pull, 2)
    _pull = packet(pull, 4)
    Agent.update(clock, fn _ -> 900 end)
    send(pid, :tick)
    _ = :sys.get_state(pid)
    refute_receive {:transcribe, _, _}
    refute_receive {:ingress, _, _, _}
  end

  test "one work slot, explicit interruption cancels synthesis; playback and leave clean up", %{
    connection: c
  } do
    pid = join(c)
    assert {:ok, _} = LiveVoice.action(c, %{"action" => "speak", "text" => "hello"})
    assert_receive {:synthesize, job, "hello"}

    assert {:error, :voice_busy_or_invalid_text} =
             LiveVoice.action(c, %{"action" => "speak", "text" => "queued"})

    monitor = Process.monitor(job)
    assert {:ok, _} = LiveVoice.action(c, %{"action" => "interrupt"})
    assert_receive {:DOWN, ^monitor, :process, ^job, :killed}
    assert_receive {:stop, 10}
    send(job, :synthesize)
    refute_receive {:play, _, _}
    assert {:ok, _} = LiveVoice.action(c, %{"action" => "speak", "text" => "again"})
    assert_receive {:synthesize, job, "again"}
    send(job, :synthesize)
    assert_receive {:play, 10, "OggSspeech"}
    assert :sys.get_state(pid).work == nil
  end

  test "voice reconnect stops session, cancels pulls and never replays", %{connection: c} do
    pid = join(c)
    pull = listen(c, pid)
    pull = packet(pull, 1)
    monitor = Process.monitor(pid)
    send(pull, {:packet, {:ok, :session2, %{99 => 42}, {{2, 1920, 99}, "opus"}}})
    assert_receive {:leave, 7, 10}
    assert_receive {:DOWN, ^monitor, :process, ^pid, :normal}
    refute_receive {:transcribe, _, _}
  end

  test "500-frame bound and zero pending STT jobs; interruption deletes active artifacts", %{
    connection: c,
    clock: clock
  } do
    pid = join(c)
    pull = listen(c, pid)
    pull = Enum.reduce(1..500, pull, fn seq, reader -> packet(reader, seq) end)
    assert_receive {:transcribe, job, artifact}
    assert {:ok, data, _} = Media.read(artifact)
    assert byte_size(data) == 2004
    pull = packet(pull, 501)
    _pull = packet(pull, 502)
    Agent.update(clock, fn _ -> 900 end)
    send(pid, :tick)
    _ = :sys.get_state(pid)
    assert :sys.get_state(pid).utterance == nil
    refute_receive {:transcribe, _, _}
    monitor = Process.monitor(job)
    assert {:ok, _} = LiveVoice.action(c, %{"action" => "interrupt"})
    assert_receive {:DOWN, ^monitor, :process, ^job, :killed}
    assert {:error, :invalid_artifact} = Media.read(artifact)
    refute_receive {:ingress, _, _, _}
  end

  test "provider membership changes fail closed and stop playback", %{connection: c} do
    pid = join(c)
    monitor = Process.monitor(pid)
    options = %{channel_connection_id: c.id, channel_connection_epoch: c.epoch}
    LiveVoice.provider_state(options, %{guild_id: 10, channel_id: 20, user_id: 999}, "100")
    assert_receive {:leave, 7, 10}
    assert_receive {:DOWN, ^monitor, :process, ^pid, :normal}
  end

  test "Gateway supervisor shutdown owns session and blocked read cleanup", %{connection: c} do
    pid = join(c)
    pull = listen(c, pid)
    monitor = Process.monitor(pid)
    read_monitor = Process.monitor(pull)
    stop_supervised!(:voiceSupervisor)
    assert_receive {:leave, 7, 10}
    assert_receive {:DOWN, ^monitor, :process, ^pid, :shutdown}
    assert_receive {:DOWN, ^read_monitor, :process, ^pull, :killed}
  end

  test "bounded timeout, inactivity and supervised shutdown cancel outstanding work", %{
    connection: c,
    clock: clock,
    supervisor: supervisor
  } do
    pid = join(c)
    pull = listen(c, pid)
    monitor = Process.monitor(pull)
    %{pull: %{task: %{ref: ref}}} = :sys.get_state(pid)
    send(pid, {:deadline, ref})
    assert_receive {:DOWN, ^monitor, :process, ^pull, :killed}
    assert {:ok, _} = LiveVoice.action(c, %{"action" => "speak", "text" => "pending"})
    assert_receive {:synthesize, job, _}
    job_monitor = Process.monitor(job)
    Agent.update(clock, fn _ -> 60_001 end)
    monitor = Process.monitor(pid)
    send(pid, :tick)
    assert_receive {:DOWN, ^monitor, :process, ^pid, :normal}
    assert_receive {:DOWN, ^job_monitor, :process, ^job, :killed}
    assert_receive {:leave, 7, 10}
    assert DynamicSupervisor.which_children(supervisor) == []
  end
end
