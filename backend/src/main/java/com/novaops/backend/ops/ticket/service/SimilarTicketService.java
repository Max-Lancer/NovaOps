package com.novaops.backend.ops.ticket.service;

import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.ops.ticket.mapper.TicketMapper;
import com.novaops.backend.ops.ticket.mapper.TicketRetrospectiveMapper;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;

@Service
public class SimilarTicketService {

  private static final int MAX_TERMS = 12;
  private static final Pattern COMMON = Pattern.compile("工单|问题|故障|异常|处理|报修|无法|失败|请求|反馈");
  private static final Pattern TERM = Pattern.compile("\\p{IsHan}+|[a-z0-9]+");
  private static final Set<String> STOP = Set.of("tenant", "ticket", "issue", "error", "problem");

  private final AuthService auth;
  private final TicketMapper tickets;
  private final TicketRetrospectiveMapper drafts;

  public SimilarTicketService(AuthService auth, TicketMapper tickets, TicketRetrospectiveMapper drafts) {
    this.auth = auth;
    this.tickets = tickets;
    this.drafts = drafts;
  }

  public record Match(String ticketId, String documentId, String summary, String resolution,
                      List<String> matchedKeywords) {}

  public List<Match> find(CurrentSession session, String ticketId) {
    auth.requireEnabledUser(session.getUserId());
    // 候选跨工单，负责人对自己单据的例外读取权不适用。
    auth.requirePermission(session, "ticket:view");
    auth.requirePermission(session, "agent:task");
    auth.requirePermission(session, "kb:view");
    var ticket = tickets.findTicket(ticketId);
    if (ticket == null) {
      throw new BusinessException(404, "工单不存在");
    }
    List<String> terms = keywords(ticket.getTitle());
    if (terms.isEmpty()) {
      return List.of();
    }
    return drafts.similar(ticket.getId(), terms).stream().map(candidate -> {
      String title = candidate.title().toLowerCase(Locale.ROOT);
      List<String> matches = terms.stream().filter(title::contains).toList();
      return new Match(candidate.ticketId(), candidate.documentId(), candidate.summary(),
          candidate.resolution(), matches);
    }).filter(item -> !item.matchedKeywords().isEmpty()).toList();
  }

  // 过滤通用词和数字序号，再按相邻汉字或英数串去重，限制单次查询的匹配次数。
  static List<String> keywords(String title) {
    var parts = TERM.matcher(COMMON.matcher(title.toLowerCase(Locale.ROOT)).replaceAll(" "));
    var words = new LinkedHashSet<String>();
    while (words.size() < MAX_TERMS && parts.find()) {
      String part = parts.group();
      if (Character.UnicodeScript.of(part.codePointAt(0)) == Character.UnicodeScript.HAN) {
        int[] points = part.codePoints().toArray();
        for (int i = 1; i < points.length && words.size() < MAX_TERMS; i++) {
          words.add(new String(points, i - 1, 2));
        }
      } else if (part.length() >= 2 && !STOP.contains(part) && !part.chars().allMatch(Character::isDigit)) {
        words.add(part);
      }
    }
    return List.copyOf(words);
  }
}
