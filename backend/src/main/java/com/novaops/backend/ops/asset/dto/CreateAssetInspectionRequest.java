package com.novaops.backend.ops.asset.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;

public record CreateAssetInspectionRequest(
    @NotBlank(message = "巡检名称不能为空") @Size(max = 100) String title,
    @NotNull @Size(min = 1, max = 12, message = "检查项需要 1 到 12 项")
    List<@NotBlank @Size(max = 100) String> checkNames) {
}
