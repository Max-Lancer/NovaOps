package com.novaops.backend.agent.engine;

import com.novaops.backend.common.exception.BusinessException;
import java.net.SocketTimeoutException;
import java.sql.SQLTransientException;
import java.util.concurrent.RejectedExecutionException;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.TransientDataAccessException;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClientResponseException;

/** Infrastructure failures interrupt the attempt without consuming a business replan. */
public final class TaskRetry extends RuntimeException {
  public enum Reason { CAPACITY, DATABASE, MODEL, RETRIEVAL }
  private final Reason reason;

  public TaskRetry(Reason reason, Throwable cause) {
    super(reason.name(), cause);
    this.reason = reason;
  }

  public Reason reason() {
    return reason;
  }

  public static void propagate(Throwable failure, Reason service) {
    for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
      if (cause instanceof ExecutionLease.Lost lost) throw lost;
      if (cause instanceof TaskRetry retry) throw retry;
      if (cause instanceof UncertainWriteException || cause instanceof UncertainMcpCallException
          || cause instanceof BusinessException) return;
      if (cause instanceof RejectedExecutionException) throw new TaskRetry(Reason.CAPACITY, failure);
      if (cause instanceof TransientDataAccessException || cause instanceof DataAccessResourceFailureException
          || cause instanceof CannotCreateTransactionException || cause instanceof SQLTransientException) {
        throw new TaskRetry(Reason.DATABASE, failure);
      }
      if (cause instanceof RestClientResponseException http) {
        if (http.getStatusCode().value() == 429 || http.getStatusCode().is5xxServerError()) {
          throw new TaskRetry(service, failure);
        }
        return;
      }
      if (cause instanceof ResourceAccessException || cause instanceof SocketTimeoutException
          || cause instanceof java.net.ConnectException || cause instanceof java.net.http.HttpTimeoutException
          || cause instanceof org.springframework.ai.retry.TransientAiException) {
        throw new TaskRetry(service, failure);
      }
    }
  }
}
