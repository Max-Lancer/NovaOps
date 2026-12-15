package com.novaops.backend.agent.task;

import com.novaops.backend.agent.engine.model.EngineEvent;
import com.novaops.backend.agent.engine.model.EngineState;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Future;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/**
 * 一次任务运行的内存会话：引擎状态 + 事件历史 + 已附着的 SSE 连接。
 * 事件由引擎线程直接推送给所有连接（与既有 chat SSE 同一线程模型）；
 * 流断开后可重新附着。进程重启后只重建待确认事件，历史从详情读取。
 */
public class AgentTaskSession {

  private final String taskId;
  private volatile EngineState state;
  private final List<EngineEvent> history = new ArrayList<>();
  private final List<SseEmitter> emitters = new ArrayList<>();
  private volatile Future<?> future;
  private volatile boolean terminal;

  public AgentTaskSession(String taskId, EngineState state) {
    this.taskId = taskId;
    this.state = state;
  }

  public String taskId() {
    return taskId;
  }

  public EngineState state() {
    return state;
  }

  synchronized void resume(EngineState restored) {
    state = restored;
    history.removeIf(event -> "confirm_required".equals(event.type()));
  }

  /** Release old connections when execution is handed back to the durable queue. */
  synchronized void disconnect() {
    for (SseEmitter emitter : new ArrayList<>(emitters)) {
      emitter.complete();
    }
    emitters.clear();
  }

  public Future<?> future() {
    return future;
  }

  public void future(Future<?> future) {
    this.future = future;
  }

  public boolean isTerminal() {
    return terminal;
  }

  public void markTerminal() {
    terminal = true;
  }

  /** 引擎线程调用：记录事件并广播给所有存活连接。 */
  public synchronized void record(EngineEvent event) {
    history.add(event);
    for (SseEmitter emitter : new ArrayList<>(emitters)) {
      send(emitter, event);
    }
  }

  /** 仅供同包测试读取已广播的事件序列。 */
  synchronized List<EngineEvent> historySnapshot() {
    return List.copyOf(history);
  }

  /** 新连接：回放全部历史事件；任务已终态则发送后立即完成。 */
  public synchronized SseEmitter attach() {
    SseEmitter emitter = new SseEmitter(0L);
    for (EngineEvent event : history) {
      send(emitter, event);
    }
    if (!terminal) {
      emitters.add(emitter);
    } else {
      emitter.complete();
    }
    return emitter;
  }

  private void send(SseEmitter emitter, EngineEvent event) {
    try {
      // 引擎时间戳并入 SSE 载荷，前端据此计算每步相对耗时
      java.util.Map<String, Object> data = new java.util.LinkedHashMap<>(event.payload());
      data.put("at", event.at());
      // A live stream is only a notification channel. Clients reconcile with committed detail.
      data.put("taskId", taskId);
      data.put("leaseEpoch", state.ctx().lease() == null ? 0L : state.ctx().lease().epoch());
      emitter.send(SseEmitter.event().name(event.type()).data(data));
      if (terminal && isTerminalEvent(event)) {
        emitter.complete();
      }
    } catch (IOException disconnected) {
      // The servlet container dispatches the I/O failure. Do not complete it a second time.
      emitters.remove(emitter);
    } catch (Exception ex) {
      emitters.remove(emitter);
      emitter.completeWithError(ex);
    }
  }

  private boolean isTerminalEvent(EngineEvent event) {
    return "result".equals(event.type()) || "error".equals(event.type());
  }
}
