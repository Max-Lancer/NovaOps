package com.novaops.backend.ops.ticket.service;

import com.novaops.backend.common.exception.BusinessException;
import java.io.IOException;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Component
public class TicketMessageEvents {
  private static final int MAX_STREAMS_PER_USER = 8;
  private static final long STREAM_TIMEOUT_MS = 90_000;
  private final Map<String, Set<SseEmitter>> subscriptions = new ConcurrentHashMap<>();

  public SseEmitter open(String userId) {
    var emitter = new SseEmitter(STREAM_TIMEOUT_MS);
    Runnable remove = () -> unsubscribe(userId, emitter);
    emitter.onCompletion(remove);
    emitter.onTimeout(remove);
    emitter.onError(error -> remove.run());
    subscriptions.compute(userId, (id, streams) -> {
      if (streams != null && streams.size() >= MAX_STREAMS_PER_USER) {
        throw new BusinessException(429, "工单消息连接达到上限");
      }
      var active = new HashSet<>(streams == null ? Set.<SseEmitter>of() : streams);
      active.add(emitter);
      return Set.copyOf(active);
    });
    send(userId, emitter, "ready");
    return emitter;
  }

  @TransactionalEventListener
  void changed(TicketConversationChanged event) {
    for (String userId : event.userIds()) {
      for (SseEmitter emitter : subscriptions.getOrDefault(userId, Set.of())) {
        send(userId, emitter, "updated");
      }
    }
  }

  @Scheduled(fixedDelay = 20_000)
  void heartbeat() {
    subscriptions.forEach((userId, streams) -> {
      for (SseEmitter emitter : streams) {
        send(userId, emitter, "heartbeat");
      }
    });
  }

  // 推送只要求重新读取。正文、工单号和未读数均从重新鉴权的 HTTP 接口取得。
  private void send(String userId, SseEmitter emitter, String event) {
    try {
      emitter.send(SseEmitter.event().name(event).data(Map.of()));
    } catch (IOException | IllegalStateException error) {
      unsubscribe(userId, emitter);
      emitter.completeWithError(error);
    }
  }

  private void unsubscribe(String userId, SseEmitter emitter) {
    subscriptions.computeIfPresent(userId, (id, streams) -> {
      var remaining = new HashSet<>(streams);
      remaining.remove(emitter);
      return remaining.isEmpty() ? null : Set.copyOf(remaining);
    });
  }
}
