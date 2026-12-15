package com.novaops.backend.common.exception;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.novaops.backend.common.web.RequestAttributes;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.context.request.async.AsyncRequestNotUsableException;

class DisconnectedResponseTest {
  @RestController
  static class Endpoints {
    @GetMapping("/events")
    void disconnect(HttpServletResponse response) throws AsyncRequestNotUsableException {
      response.setContentType(MediaType.TEXT_EVENT_STREAM_VALUE);
      throw new AsyncRequestNotUsableException("client closed");
    }

    @GetMapping("/raw")
    void raw(HttpServletResponse response) throws IOException {
      response.setContentType("text/event-stream;charset=UTF-8");
      throw new IOException("connection reset");
    }

    @GetMapping("/io")
    void io() throws IOException {
      throw new IOException("file read failed");
    }

    @GetMapping("/ordinary")
    void fail() {
      throw new BusinessException(403, "denied");
    }
  }

  @Test
  void disconnectedStreamDoesNotWriteJsonAndOrdinaryErrorsStillDo() throws Exception {
    var mvc = MockMvcBuilders.standaloneSetup(new Endpoints())
        .setControllerAdvice(new GlobalExceptionHandler()).build();
    mvc.perform(get("/events"))
        .andExpect(request().attribute(RequestAttributes.EXCEPTION_TYPE, "AsyncRequestNotUsableException"))
        .andExpect(content().string(""));
    mvc.perform(get("/raw"))
        .andExpect(request().attribute(RequestAttributes.EXCEPTION_TYPE, "IOException"))
        .andExpect(content().string(""));
    mvc.perform(get("/io"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.code").value(500));
    mvc.perform(get("/ordinary"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.code").value(403));
  }
}
