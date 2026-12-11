package com.novaops.backend.ops.asset.dto;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import java.util.List;

public record CompleteAssetInspectionRequest(
    @NotNull @Size(min = 1, max = 12) List<@NotNull @Valid ItemResult> results) {

  public record ItemResult(
      @NotNull @Positive Integer itemNo,
      @NotNull @Pattern(regexp = "normal|abnormal", message = "检查结果必须为正常或异常") String result,
      @Size(max = 500, message = "检查说明不能超过 500 字") String note) {
  }
}
