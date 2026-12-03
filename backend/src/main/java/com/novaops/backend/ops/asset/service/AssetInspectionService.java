package com.novaops.backend.ops.asset.service;

import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.api.PageResult;
import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.common.util.DateTimeUtils;
import com.novaops.backend.common.util.IdGenerator;
import com.novaops.backend.common.util.StringUtils;
import com.novaops.backend.ops.asset.dto.AssetInspectionDetail;
import com.novaops.backend.ops.asset.dto.AssetInspectionResponse;
import com.novaops.backend.ops.asset.dto.AssetInspectionResponse.TicketLink;
import com.novaops.backend.ops.asset.dto.CompleteAssetInspectionRequest;
import com.novaops.backend.ops.asset.dto.CompleteAssetInspectionRequest.ItemResult;
import com.novaops.backend.ops.asset.dto.CreateAssetInspectionRequest;
import com.novaops.backend.ops.asset.mapper.AssetInspectionMapper;
import com.novaops.backend.ops.asset.mapper.AssetMapper;
import com.novaops.backend.ops.asset.model.AssetInspectionItem;
import com.novaops.backend.ops.asset.model.AssetInspectionRecord;
import com.novaops.backend.ops.asset.model.AssetRecord;
import com.novaops.backend.ops.ticket.dto.CreateTicketRequest;
import com.novaops.backend.ops.ticket.service.TicketService;
import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AssetInspectionService {
  private static final int PAGE_SIZE = 10;
  private final AssetMapper assets;
  private final AssetInspectionMapper inspections;
  private final AuthService auth;
  private final TicketService tickets;

  public AssetInspectionService(
      AssetMapper assets, AssetInspectionMapper inspections, AuthService auth, TicketService tickets) {
    this.assets = assets;
    this.inspections = inspections;
    this.auth = auth;
    this.tickets = tickets;
  }

  public PageResult<AssetInspectionResponse> list(CurrentSession session, String assetId, Integer page) {
    requireAssetView(session, assetId);
    long currentPage = page == null ? 1 : page;
    var rows = inspections.list(assetId, (currentPage - 1) * PAGE_SIZE, PAGE_SIZE);
    boolean canViewTickets = auth.hasPermission(session, "ticket:view");
    return new PageResult<>(rows.stream().map(row -> response(session, row, canViewTickets)).toList(),
        currentPage, PAGE_SIZE, inspections.count(assetId));
  }

  @Transactional(readOnly = true)
  public AssetInspectionDetail detail(CurrentSession session, String assetId, String id) {
    requireAssetView(session, assetId);
    return detailOf(session, requireInspection(assetId, id));
  }

  @Transactional
  public AssetInspectionDetail create(CurrentSession session, String assetId, CreateAssetInspectionRequest request) {
    lockActiveAsset(session, assetId);
    List<String> checks = request.checkNames().stream().map(String::strip).toList();
    if (checks.stream().distinct().count() != checks.size()) {
      throw new BusinessException(400, "检查项名称不能重复");
    }

    String id = IdGenerator.randomId("insp");
    var items = IntStream.range(0, checks.size())
        .mapToObj(index -> new AssetInspectionItem(index + 1, checks.get(index), null, null)).toList();
    inspections.insert(id, assetId, request.title().strip(), session.getUserId(), LocalDateTime.now());
    inspections.insertItems(id, items);
    return detailOf(session, requireInspection(assetId, id));
  }

  @Transactional(isolation = Isolation.READ_COMMITTED)
  public AssetInspectionDetail complete(
      CurrentSession session, String assetId, String id, CompleteAssetInspectionRequest request) {
    lockActiveAsset(session, assetId);
    if (!"pending".equals(requireInspection(assetId, id).status())) {
      throw new BusinessException(409, "这次巡检已经提交");
    }

    var validated = validateResults(inspections.items(id), request.results());
    String status = validated.values().stream().anyMatch(item -> "abnormal".equals(item.result()))
        ? "abnormal" : "normal";
    validated.forEach((number, item) -> inspections.setResult(id, number, item.result(), item.note()));
    if (inspections.complete(id, status, session.getUserId(), LocalDateTime.now()) != 1) {
      throw new BusinessException(409, "这次巡检已经提交");
    }
    return detailOf(session, requireInspection(assetId, id));
  }

  @Transactional(isolation = Isolation.READ_COMMITTED)
  public AssetInspectionDetail raiseTicket(CurrentSession session, String assetId, String id) {
    auth.requirePermission(session, "ticket:create");
    // 权限查询可能先建立事务快照。拿到资产锁后读取已提交的巡检状态，重试才能复用已有工单。
    AssetRecord asset = lockActiveAsset(session, assetId);
    var inspection = requireInspection(assetId, id);
    if (!"abnormal".equals(inspection.status())) {
      throw new BusinessException(409, "只有异常巡检可以转工单");
    }
    if (inspection.ticketId() != null) {
      return detailOf(session, inspection);
    }

    String findings = inspections.items(id).stream().filter(item -> "abnormal".equals(item.result()))
        .map(item -> "- " + item.name() + "：" + item.note()).collect(Collectors.joining("\n"));
    var request = new CreateTicketRequest();
    request.setTitle(StringUtils.truncateByCodePoints("巡检异常 · " + asset.getName(), 255));
    request.setDescription("资产：" + asset.getAssetNo() + " / " + asset.getName()
        + "\n巡检：" + inspection.title() + "（" + inspection.id() + "）"
        + "\n异常检查项：\n" + findings);
    request.setAssetIds(List.of(assetId));
    String ticketId = tickets.create(session, request).getId();
    if (inspections.attachTicket(id, ticketId) != 1) {
      throw new BusinessException(409, "巡检关联已变化，请刷新后查看");
    }
    return detailOf(session, requireInspection(assetId, id));
  }

  private Map<Integer, ItemResult> validateResults(List<AssetInspectionItem> items, List<ItemResult> results) {
    var submitted = new HashMap<Integer, ItemResult>();
    for (var result : results) {
      String note = result.note() == null ? "" : result.note().strip();
      if ("abnormal".equals(result.result()) && note.isEmpty()) {
        throw new BusinessException(400, "异常检查项必须填写说明");
      }
      var normalized = new ItemResult(result.itemNo(), result.result(), note.isEmpty() ? null : note);
      if (submitted.putIfAbsent(result.itemNo(), normalized) != null) {
        throw new BusinessException(400, "请为每个检查项提交一次结果");
      }
    }
    if (items.size() != submitted.size() || items.stream().anyMatch(item -> !submitted.containsKey(item.itemNo()))) {
      throw new BusinessException(400, "请提交本次巡检的全部检查项");
    }
    return submitted;
  }

  private void requireAssetView(CurrentSession session, String assetId) {
    auth.requirePermission(session, "asset:view");
    if (assets.findAsset(assetId) == null) {
      throw new BusinessException(404, "资产不存在");
    }
  }

  private AssetRecord lockActiveAsset(CurrentSession session, String assetId) {
    auth.requirePermission(session, "asset:view");
    auth.requirePermission(session, "asset:inspect");
    AssetRecord asset = assets.lockAsset(assetId);
    if (asset == null) {
      throw new BusinessException(404, "资产不存在");
    }
    if ("scrapped".equals(asset.getStatus())) {
      throw new BusinessException(409, "报废资产的巡检记录仅可查看");
    }
    return asset;
  }

  private AssetInspectionRecord requireInspection(String assetId, String id) {
    var row = inspections.find(assetId, id);
    if (row == null) {
      throw new BusinessException(404, "巡检记录不存在");
    }
    return row;
  }

  private AssetInspectionDetail detailOf(CurrentSession session, AssetInspectionRecord row) {
    boolean canViewTickets = row.ticketId() != null && auth.hasPermission(session, "ticket:view");
    return new AssetInspectionDetail(response(session, row, canViewTickets), inspections.items(row.id()));
  }

  private static AssetInspectionResponse response(
      CurrentSession session, AssetInspectionRecord row, boolean canViewTickets) {
    boolean hasTicket = row.ticketId() != null;
    String viewerId = session.getUserId();
    boolean canOpenDetail = canViewTickets || viewerId.equals(row.ticketAssigneeId());
    boolean canOpenReport = viewerId.equals(row.ticketCreatorId());
    var link = hasTicket && (canOpenDetail || canOpenReport)
        ? new TicketLink(row.ticketId(), row.ticketStatus(), canOpenDetail ? "detail" : "reported")
        : null;
    return new AssetInspectionResponse(row.id(), row.title(), row.status(), row.creatorName(),
        DateTimeUtils.toIsoString(row.createdAt()), row.operatorName(), DateTimeUtils.toIsoString(row.completedAt()),
        hasTicket, link);
  }
}
