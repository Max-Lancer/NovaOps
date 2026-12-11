package com.novaops.backend.ops.ticket.service;

import java.util.Arrays;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;

record TicketConversationChanged(Set<String> userIds) {
  static TicketConversationChanged forUsers(String... userIds) {
    return new TicketConversationChanged(Arrays.stream(userIds).filter(Objects::nonNull)
        .collect(Collectors.toUnmodifiableSet()));
  }
}
