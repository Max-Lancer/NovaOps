package com.novaops.backend.ops.ticket.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

public record SendTicketMessageRequest(
    @NotBlank
    @Pattern(regexp = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
        message = "客户端消息 ID 格式不正确")
    String clientMessageId,
    @NotBlank(message = "消息不能为空")
    @Size(max = 2000, message = "消息长度不能超过 2000 个字符")
    String content) {
}
