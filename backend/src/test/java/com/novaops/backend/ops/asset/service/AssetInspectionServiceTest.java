package com.novaops.backend.ops.asset.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.ops.asset.dto.CompleteAssetInspectionRequest;
import com.novaops.backend.ops.asset.dto.CompleteAssetInspectionRequest.ItemResult;
import com.novaops.backend.ops.asset.dto.CreateAssetInspectionRequest;
import com.novaops.backend.ops.asset.mapper.AssetInspectionMapper;
import com.novaops.backend.ops.asset.mapper.AssetMapper;
import com.novaops.backend.ops.asset.model.AssetInspectionItem;
import com.novaops.backend.ops.asset.model.AssetInspectionRecord;
import com.novaops.backend.ops.asset.model.AssetRecord;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentMatchers;

class AssetInspectionServiceTest {
  private static final String ASSET_ID = "asset-1";
  private static final String INSPECTION_ID = "insp-1";
  private static final CurrentSession STAFF = new CurrentSession("u-staff", "staff", "运维专员");
  private final AssetMapper assets = mock(AssetMapper.class);
  private final AssetInspectionMapper inspections = mock(AssetInspectionMapper.class);
  private final AuthService auth = mock(AuthService.class);
  private final AssetInspectionService service = new AssetInspectionService(assets, inspections, auth);
  private final AssetRecord asset = new AssetRecord();

  @BeforeEach
  void setup() {
    asset.setId(ASSET_ID);
    asset.setStatus("in_use");
    when(assets.findAsset(ASSET_ID)).thenReturn(asset);
    when(assets.lockAsset(ASSET_ID)).thenReturn(asset);
  }

  @Test
  void assetReaderCannotCreateInspection() {
    doThrow(new BusinessException(403, "无权限")).when(auth).requirePermission(STAFF, "asset:inspect");

    assertThatThrownBy(() -> service.create(STAFF, ASSET_ID, new CreateAssetInspectionRequest("巡检", List.of("告警"))))
        .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getCode()).isEqualTo(403));
    verifyNoInteractions(inspections);
  }

  @Test
  void scrappedAssetCanReadHistoryButCannotCreateOrComplete() {
    asset.setStatus("scrapped");
    when(inspections.find(ASSET_ID, INSPECTION_ID)).thenReturn(inspection("pending"));
    when(inspections.items(INSPECTION_ID)).thenReturn(List.of(new AssetInspectionItem(1, "状态", null, null)));

    assertThat(service.detail(STAFF, ASSET_ID, INSPECTION_ID).items()).hasSize(1);
    assertThatThrownBy(() -> service.create(STAFF, ASSET_ID, new CreateAssetInspectionRequest("巡检", List.of("告警"))))
        .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getCode()).isEqualTo(409));
    assertThatThrownBy(() -> service.complete(STAFF, ASSET_ID, INSPECTION_ID,
        new CompleteAssetInspectionRequest(List.of(new ItemResult(1, "normal", null)))))
        .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getCode()).isEqualTo(409));
  }

  @Test
  void cannotReadAnInspectionThroughTheWrongAsset() {
    assertThatThrownBy(() -> service.detail(STAFF, ASSET_ID, "from-another-asset"))
        .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getCode()).isEqualTo(404));
  }

  @Test
  void rejectsDuplicateCheckNamesAfterTrimming() {
    assertThatThrownBy(() -> service.create(STAFF, ASSET_ID,
        new CreateAssetInspectionRequest("巡检", List.of("设备状态", " 设备状态 "))))
        .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getCode()).isEqualTo(400));
    verifyNoInteractions(inspections);
  }

  @Test
  void rejectsMissingForeignDuplicateAndUnexplainedResults() {
    stubPending();
    assertInvalid(new ItemResult(1, "abnormal", " "));
    assertInvalid(new ItemResult(2, "normal", null));
    assertInvalid(new ItemResult(1, "normal", null), new ItemResult(1, "normal", null));
    assertInvalid();
  }

  @Test
  void derivesAbnormalStatusFromValidatedItemResults() {
    stubPending();
    when(inspections.find(ASSET_ID, INSPECTION_ID)).thenReturn(inspection("pending"), inspection("abnormal"));
    when(inspections.complete(eq(INSPECTION_ID), eq("abnormal"), eq(STAFF.getUserId()), ArgumentMatchers.any()))
        .thenReturn(1);

    var detail = service.complete(STAFF, ASSET_ID, INSPECTION_ID,
        new CompleteAssetInspectionRequest(List.of(new ItemResult(1, "abnormal", " 端口告警 "))));
    assertThat(detail.inspection().status()).isEqualTo("abnormal");
    org.mockito.Mockito.verify(inspections).setResult(INSPECTION_ID, 1, "abnormal", "端口告警");
  }

  private void stubPending() {
    when(inspections.find(ASSET_ID, INSPECTION_ID)).thenReturn(inspection("pending"));
    when(inspections.items(INSPECTION_ID)).thenReturn(List.of(new AssetInspectionItem(1, "状态", null, null)));
  }

  private void assertInvalid(ItemResult... results) {
    assertThatThrownBy(() -> service.complete(STAFF, ASSET_ID, INSPECTION_ID,
        new CompleteAssetInspectionRequest(List.of(results))))
        .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getCode()).isEqualTo(400));
  }

  private AssetInspectionRecord inspection(String status) {
    return new AssetInspectionRecord(INSPECTION_ID, "巡检", status, "运维专员", LocalDateTime.now(), null, null);
  }
}
