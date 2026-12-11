package com.novaops.backend.ops.asset.service;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.ops.asset.mapper.AssetMapper;
import com.novaops.backend.ops.asset.model.AssetRecord;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class AssetRelatedTicketScopeTest {
  @ParameterizedTest
  @ValueSource(booleans = {true, false})
  void usesTheSameTicketVisibilityAsTheTicketDetailEndpoint(boolean canViewAll) {
    var assetMapper = mock(AssetMapper.class);
    var auth = mock(AuthService.class);
    var session = new CurrentSession("viewer", "viewer", "查看者");
    var asset = new AssetRecord();
    asset.setId("asset-1");
    when(assetMapper.findAsset("asset-1")).thenReturn(asset);
    when(auth.hasPermission(session, "ticket:view")).thenReturn(canViewAll);

    new AssetService(assetMapper, auth).detail(session, "asset-1");

    verify(assetMapper).listRelatedTickets("asset-1", "viewer", canViewAll);
  }
}
