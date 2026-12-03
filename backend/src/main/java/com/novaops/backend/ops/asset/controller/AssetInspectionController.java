package com.novaops.backend.ops.asset.controller;

import com.novaops.backend.common.api.ApiResponse;
import com.novaops.backend.common.api.PageResult;
import com.novaops.backend.common.security.RequestContext;
import com.novaops.backend.ops.asset.dto.AssetInspectionDetail;
import com.novaops.backend.ops.asset.dto.AssetInspectionQuery;
import com.novaops.backend.ops.asset.dto.AssetInspectionResponse;
import com.novaops.backend.ops.asset.dto.CompleteAssetInspectionRequest;
import com.novaops.backend.ops.asset.dto.CreateAssetInspectionRequest;
import com.novaops.backend.ops.asset.service.AssetInspectionService;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/assets/{assetId}/inspections")
public class AssetInspectionController {
  private final AssetInspectionService service;

  public AssetInspectionController(AssetInspectionService service) {
    this.service = service;
  }

  @GetMapping
  public ApiResponse<PageResult<AssetInspectionResponse>> list(
      @PathVariable("assetId") String assetId, @Valid @ModelAttribute AssetInspectionQuery query) {
    return ApiResponse.success(service.list(RequestContext.getRequired(), assetId, query.page()));
  }

  @GetMapping("/{inspectionId}")
  public ApiResponse<AssetInspectionDetail> detail(
      @PathVariable("assetId") String assetId, @PathVariable("inspectionId") String id) {
    return ApiResponse.success(service.detail(RequestContext.getRequired(), assetId, id));
  }

  @PostMapping
  public ApiResponse<AssetInspectionDetail> create(
      @PathVariable("assetId") String assetId, @Valid @RequestBody CreateAssetInspectionRequest request) {
    return ApiResponse.success(service.create(RequestContext.getRequired(), assetId, request));
  }

  @PostMapping("/{inspectionId}/ticket")
  public ApiResponse<AssetInspectionDetail> raiseTicket(
      @PathVariable("assetId") String assetId, @PathVariable("inspectionId") String id) {
    return ApiResponse.success(service.raiseTicket(RequestContext.getRequired(), assetId, id));
  }

  @PostMapping("/{inspectionId}/complete")
  public ApiResponse<AssetInspectionDetail> complete(
      @PathVariable("assetId") String assetId, @PathVariable("inspectionId") String id,
      @Valid @RequestBody CompleteAssetInspectionRequest request) {
    return ApiResponse.success(service.complete(RequestContext.getRequired(), assetId, id, request));
  }
}
