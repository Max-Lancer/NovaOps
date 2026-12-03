package com.novaops.backend.ops.asset.model;

import java.time.LocalDateTime;

public record AssetInspectionRecord(
    String id, String title, String status, String creatorName, LocalDateTime createdAt,
    String operatorName, LocalDateTime completedAt,
    String ticketId, String ticketCreatorId, String ticketAssigneeId, String ticketStatus) {
}
