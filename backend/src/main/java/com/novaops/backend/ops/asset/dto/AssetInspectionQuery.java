package com.novaops.backend.ops.asset.dto;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;

public record AssetInspectionQuery(@Min(1) @Max(1_000_000) Integer page) {
}
