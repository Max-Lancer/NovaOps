package com.novaops.backend.ops.asset.dto;

import com.novaops.backend.ops.asset.model.AssetInspectionItem;
import java.util.List;

public record AssetInspectionDetail(AssetInspectionResponse inspection, List<AssetInspectionItem> items) {
}
