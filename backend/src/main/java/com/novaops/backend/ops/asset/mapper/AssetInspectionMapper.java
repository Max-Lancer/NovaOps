package com.novaops.backend.ops.asset.mapper;

import com.novaops.backend.ops.asset.model.AssetInspectionItem;
import com.novaops.backend.ops.asset.model.AssetInspectionRecord;
import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Param;

public interface AssetInspectionMapper {
  long count(@Param("assetId") String assetId);
  List<AssetInspectionRecord> list(
      @Param("assetId") String assetId, @Param("offset") long offset, @Param("limit") int limit);
  AssetInspectionRecord find(@Param("assetId") String assetId, @Param("inspectionId") String inspectionId);
  List<AssetInspectionItem> items(@Param("inspectionId") String inspectionId);

  void insert(
      @Param("id") String id, @Param("assetId") String assetId, @Param("title") String title,
      @Param("createdBy") String createdBy, @Param("at") LocalDateTime at);
  void insertItems(@Param("inspectionId") String inspectionId, @Param("items") List<AssetInspectionItem> items);

  void setResult(
      @Param("inspectionId") String inspectionId, @Param("itemNo") int itemNo,
      @Param("result") String result, @Param("note") String note);
  int attachTicket(@Param("inspectionId") String inspectionId, @Param("ticketId") String ticketId);

  int complete(
      @Param("inspectionId") String inspectionId, @Param("status") String status,
      @Param("completedBy") String completedBy, @Param("at") LocalDateTime at);
}
