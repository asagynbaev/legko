'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import ReactMarkdown from 'react-markdown';
import ChatQuestionnaire from './ChatQuestionnaire';
import { loadAnketaFields, clearAnketa } from '../lib/anketaBridge';
import { signalRService } from '../api/signalRService';
import {
  startMatching,
  sendMessage,
  createBooking,
  type MessageHistoryItem,
  type PsychologistSuggestion,
  type BookingSuggestion,
  normalizePhone
} from '../api/psychologistMatchApi';
import SurnameStep, { toPendingSurname, type PendingSurname } from './SurnameStep';
import { ClientSurnameRequiredError, hasSurname, SURNAME_TEXTS } from '../lib/clientSurname';
import { OnlineCutoffError, onlineCutoffText } from '../lib/onlineCutoff';

interface Message {
  id: string;
  text: string;
  sender: 'assistant' | 'user';
  psychologistSuggestions?: PsychologistSuggestion[];
  bookingSuggestion?: BookingSuggestion;
}

const Hero = () => {
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputText, setInputText] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [currentStreamingMessage, setCurrentStreamingMessage] = useState<string>('');
  const [currentStreamingMessageId, setCurrentStreamingMessageId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [pendingSurname, setPendingSurname] = useState<PendingSurname | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const isInitialized = useRef(false);
  const isInitializing = useRef(false);
  const isUsingSignalR = useRef(false);
  const mountedRef = useRef(true);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const abortControllerRef = useRef<AbortController | null>(null);

  const safeTimeout = useCallback((fn: () => void, ms: number) => {
    const id = setTimeout(fn, ms);
    timersRef.current.push(id);
    return id;
  }, []);

  useEffect(() => {
    mountedRef.current = true;

    if (isInitialized.current || isInitializing.current) {
      return;
    }
    isInitializing.current = true;
    initializeSession().finally(() => {
      isInitialized.current = true;
      isInitializing.current = false;
    });

    return () => {
      mountedRef.current = false;
      isInitialized.current = false;

      // Очистка всех таймеров
      timersRef.current.forEach(clearTimeout);
      timersRef.current = [];

      // Отмена pending запросов
      abortControllerRef.current?.abort();

      // Отписка от SignalR
      if (isUsingSignalR.current) {
        signalRService.offMessageChunk(handleMessageChunkRef.current);
        signalRService.offMessageComplete(handleMessageCompleteRef.current);
        signalRService.offError(handleErrorRef.current);
        signalRService.disconnect();
        isUsingSignalR.current = false;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Стабильные ссылки на хендлеры для корректной отписки
  const handleMessageChunkRef = useRef<(data: { chunk: string }) => void>(() => {});
  const handleMessageCompleteRef = useRef<(data: {
    message: string;
    sessionId: string;
    psychologistSuggestions?: PsychologistSuggestion[];
    bookingSuggestion?: BookingSuggestion;
  }) => void>(() => {});
  const handleErrorRef = useRef<(error: { message: string }) => void>(() => {});

  const setupSignalRListeners = () => {
    const handleMessageChunk = (data: { chunk: string }) => {
      if (!mountedRef.current) return;

      setCurrentStreamingMessageId(prev => {
        if (!prev) {
          const welcomeMessageId = `welcome-streaming-${Date.now()}`;
          setCurrentStreamingMessage(data.chunk);
          setMessages(msgs => {
            if (msgs.length === 0) {
              return [{ id: welcomeMessageId, text: '', sender: 'assistant' }];
            }
            return msgs;
          });
          return welcomeMessageId;
        }
        setCurrentStreamingMessage(p => p + data.chunk);
        return prev;
      });

      requestAnimationFrame(() => {
        if (messagesContainerRef.current) {
          messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
        }
      });
    };

    const handleMessageComplete = (data: {
      message: string;
      sessionId: string;
      psychologistSuggestions?: PsychologistSuggestion[];
      bookingSuggestion?: BookingSuggestion;
    }) => {
      if (!mountedRef.current) return;
      setIsLoading(false);

      setCurrentStreamingMessageId(prevStreamingId => {
        const assistantMessage: Message = {
          id: prevStreamingId || `assistant-${Date.now()}`,
          text: data.message,
          sender: 'assistant',
          psychologistSuggestions: data.psychologistSuggestions,
          bookingSuggestion: data.bookingSuggestion,
        };

        setMessages((prev) => {
          const filtered = prev.filter(msg => msg.id !== prevStreamingId);
          return [...filtered, assistantMessage];
        });
        return null;
      });

      setCurrentStreamingMessage('');
      setSessionId(data.sessionId);

      if (data.bookingSuggestion &&
          data.bookingSuggestion.masterId &&
          data.bookingSuggestion.serviceIds &&
          data.bookingSuggestion.suggestedDate &&
          data.bookingSuggestion.suggestedTime &&
          data.bookingSuggestion.clientName &&
          data.bookingSuggestion.clientPhone) {
        handleCreateBooking(data.bookingSuggestion);
      }

      safeTimeout(() => {
        inputRef.current?.focus();
      }, 100);
    };

    const handleError = (error: { message: string }) => {
      if (!mountedRef.current) return;
      setIsLoading(false);
      setCurrentStreamingMessage('');
      setError(error.message);

      setCurrentStreamingMessageId(prevStreamingId => {
        const errorMessage: Message = {
          id: `error-${Date.now()}`,
          text: `Извините, произошла ошибка: ${error.message}`,
          sender: 'assistant',
        };
        setMessages((prev) => {
          const filtered = prev.filter(msg => msg.id !== prevStreamingId);
          return [...filtered, errorMessage];
        });
        return null;
      });

      safeTimeout(() => {
        inputRef.current?.focus();
      }, 100);
    };

    // Сохраняем ссылки для отписки в cleanup
    handleMessageChunkRef.current = handleMessageChunk;
    handleMessageCompleteRef.current = handleMessageComplete;
    handleErrorRef.current = handleError;

    signalRService.onMessageChunk(handleMessageChunk);
    signalRService.onMessageComplete(handleMessageComplete);
    signalRService.onError(handleError);
  };

  useEffect(() => {
    if (messagesContainerRef.current) {
      requestAnimationFrame(() => {
        if (messagesContainerRef.current) {
          messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
        }
      });
    }
  }, [messages, isLoading, currentStreamingMessage]);

  const initializeSession = async () => {
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      setIsLoading(true);

      const useRestOnly = process.env.NEXT_PUBLIC_USE_REST_ONLY === 'true';

      try {
        if (useRestOnly) throw new Error('REST only mode');
        await signalRService.connect();
        isUsingSignalR.current = true;
        setupSignalRListeners();
        await signalRService.startMatching();
      } catch (signalRErr) {
        isUsingSignalR.current = false;
        await signalRService.disconnect();
        if (process.env.NODE_ENV === 'development' && !useRestOnly) {
          console.info('Используем REST API (SignalR недоступен или отключён)');
        }

        const response = await startMatching(undefined, controller.signal);
        if (!mountedRef.current) return;

        if (response.code === 200 && response.message) {
          setSessionId(response.message.sessionId);

          const welcomeMessage: Message = {
            id: `welcome-${Date.now()}`,
            text: response.message.message,
            sender: 'assistant',
          };
          setMessages([welcomeMessage]);
        }
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;

      console.error('Failed to initialize session:', err);
      setError('Не удалось подключиться к серверу. Пожалуйста, попробуйте позже.');

      const fallbackMessage: Message = {
        id: `fallback-${Date.now()}`,
        text: 'Привет! Я помогу тебе подобрать подходящего психолога. Расскажи, с какой ситуацией или проблемой ты хочешь обратиться?',
        sender: 'assistant',
      };
      setMessages([fallbackMessage]);
    } finally {
      if (mountedRef.current) {
        setIsLoading(false);
        inputRef.current?.focus();
      }
    }
  };

  const validateInput = (text: string): string | null => {
    const trimmed = text.trim();
    if (trimmed.length === 0) return 'Пожалуйста, введите сообщение';
    if (trimmed.length > 1000) return 'Сообщение слишком длинное (максимум 1000 символов)';
    return null;
  };

  const getMessageHistory = (): MessageHistoryItem[] => {
    return messages.map(msg => ({
      role: msg.sender === 'user' ? 'user' : 'assistant',
      content: msg.text,
      timestamp: new Date().toISOString(),
    }));
  };

  const handleSend = async () => {
    if (isLoading) return;

    const validationError = validateInput(inputText);
    if (validationError) {
      setError(validationError);
      safeTimeout(() => setError(null), 3000);
      return;
    }

    setError(null);
    const messageText = inputText.trim();
    // История прошлых сообщений — до добавления текущего. Бэкенд сам добавит текущее (request.Message).
    const messageHistory = getMessageHistory();

    const userMessage: Message = {
      id: `user-${Date.now()}`,
      text: messageText,
      sender: 'user',
    };

    setMessages((prev) => [...prev, userMessage]);
    setInputText('');
    setIsLoading(true);

    safeTimeout(() => {
      inputRef.current?.focus();
    }, 0);

    // Плейсхолдер стриминга нужен ТОЛЬКО в SignalR-режиме (туда приходят чанки).
    // В REST-режиме ответ приходит целиком, а пустой плейсхолдер-«пузырь» глушил бы
    // индикатор «печатает…» (три точки, показывается при !currentStreamingMessageId).
    let streamingMessageId: string | null = null;

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      if (isUsingSignalR.current && signalRService.isConnected()) {
        streamingMessageId = `streaming-${Date.now()}`;
        setCurrentStreamingMessageId(streamingMessageId);
        setCurrentStreamingMessage('');
        setMessages((prev) => [...prev, { id: streamingMessageId as string, text: '', sender: 'assistant' }]);
        await signalRService.sendMessage(messageText, messageHistory);
        // Ответ и снятие isLoading происходят в handleMessageComplete.
      } else {
        const response = await sendMessage(messageText, sessionId || undefined, undefined, messageHistory, controller.signal);
        if (!mountedRef.current) return;

        if (response.code === 200 && response.message) {
          const assistantMessage: Message = {
            id: `assistant-${Date.now()}`,
            text: response.message.message,
            sender: 'assistant',
            psychologistSuggestions: response.message.psychologistSuggestions,
            bookingSuggestion: response.message.bookingSuggestion,
          };

          if (response.message.sessionId) {
            setSessionId(response.message.sessionId);
          }

          setMessages((prev) => [...prev, assistantMessage]);

          safeTimeout(() => {
            inputRef.current?.focus();
          }, 100);

          const bs = response.message.bookingSuggestion;
          if (bs && bs.masterId && bs.serviceIds && bs.suggestedDate &&
              bs.suggestedTime && bs.clientName && bs.clientPhone) {
            // Автопродолжение: как только у ассистента есть все данные — сразу оформляем запись,
            // не дожидаясь, пока пользователь переспросит «ну и?».
            await handleCreateBooking(bs);
          }

          setIsLoading(false);
        } else {
          setIsLoading(false);
        }
      }
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;

      console.error('Failed to send message:', err);
      const errorText = err instanceof Error ? err.message : 'Не удалось отправить сообщение. Пожалуйста, попробуйте еще раз.';
      setError(errorText);

      if (streamingMessageId) {
        const idToRemove = streamingMessageId;
        setMessages((prev) => prev.filter(msg => msg.id !== idToRemove));
      }
      setCurrentStreamingMessageId(null);
      setCurrentStreamingMessage('');

      const errorMessage: Message = {
        id: `error-${Date.now()}`,
        text: `Извините, произошла ошибка: ${errorText}`,
        sender: 'assistant',
      };
      setMessages((prev) => [...prev, errorMessage]);
      setIsLoading(false);

      safeTimeout(() => {
        inputRef.current?.focus();
      }, 100);
    }
  };

  const handleCreateBooking = async (bookingSuggestion: BookingSuggestion) => {
    if (!bookingSuggestion.masterId || 
        !bookingSuggestion.serviceIds || 
        !bookingSuggestion.suggestedDate ||
        !bookingSuggestion.suggestedTime ||
        !bookingSuggestion.clientName ||
        !bookingSuggestion.clientPhone) {
      return;
    }

    // Новая попытка заменяет отложенную: кнопка формы не должна отправить прежнее время
    setPendingSurname(prev => prev && { ...prev, booking: bookingSuggestion });
    // Нужна фамилия, а её нет — не отправляем, спрашиваем; выбранное время остаётся в pendingSurname
    const askSurname = () => {
      setPendingSurname(prev => toPendingSurname(prev, bookingSuggestion));
      setMessages(prev => [...prev, { id: `booking-surname-${Date.now()}`, text: SURNAME_TEXTS.ask, sender: 'assistant' }]);
    };
    if (bookingSuggestion.requireClientSurname && !hasSurname(bookingSuggestion.clientName)) {
      askSurname();
      return;
    }

    try {
      setIsLoading(true);
      const serviceDuration = 60;
      const startDate = new Date(`${bookingSuggestion.suggestedDate}T${bookingSuggestion.suggestedTime}`);
      const endDate = new Date(startDate.getTime() + serviceDuration * 60000);
      const endTime = `${String(endDate.getHours()).padStart(2, '0')}:${String(endDate.getMinutes()).padStart(2, '0')}:00`;

      const bookingResponse = await createBooking({
        masterId: bookingSuggestion.masterId,
        serviceIds: bookingSuggestion.serviceIds,
        appointmentDate: bookingSuggestion.suggestedDate,
        startTime: bookingSuggestion.suggestedTime,
        endTime: endTime,
        name: bookingSuggestion.clientName,
        phone: normalizePhone(bookingSuggestion.clientPhone),
        note: bookingSuggestion.note,
        ...loadAnketaFields(),
      });

      if (bookingResponse.code === 200) {
        clearAnketa();
        setPendingSurname(null);
        const successMessage: Message = {
          id: `booking-success-${Date.now()}`,
          text: '✅ Запись успешно создана! Мы свяжемся с вами для подтверждения.',
          sender: 'assistant',
        };
        setMessages((prev) => [...prev, successMessage]);
      }
    } catch (err: unknown) {
      if (err instanceof ClientSurnameRequiredError) {
        askSurname();
        return;
      }
      if (err instanceof OnlineCutoffError) {
        // Введённые имя/фамилия (pendingSurname) не трогаем: клиент называет другое время — оно заменит отложенное
        setMessages((prev) => [...prev, {
          id: `booking-cutoff-${Date.now()}`,
          text: onlineCutoffText(err, bookingSuggestion.suggestedDate),
          sender: 'assistant',
        }]);
        return;
      }
      console.error('Failed to create booking:', err);
      const errorMessage: Message = {
        id: `booking-error-${Date.now()}`,
        text: `Не удалось создать запись: ${err instanceof Error ? err.message : 'Произошла ошибка'}. Пожалуйста, попробуйте еще раз или свяжитесь с нами напрямую.`,
        sender: 'assistant',
      };
      setMessages((prev) => [...prev, errorMessage]);
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeyPress = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <section className="hero hero--chat">
      {/* Hero headline */}
      <div className="hero__top container">
        <div className="hero__badge">
          <span className="hero__badge-dot"></span>
          Онлайн-консультации с проверенными психологами
        </div>
        <h1 className="hero__title">
          Найти своего психолога <span className="hero__title-accent">Легко</span>
        </h1>
        <p className="hero__subtitle">
          Не знаете, с чего начать? Расскажите немного о том, что вас беспокоит. Наш помощник Элли поможет понять ваш запрос и предложит психологов, которые работают с такими ситуациями
        </p>
      </div>

      <div className="hero__container container">
        {/* Left - AI Chat */}
        <div className={`hero__chat ${formOpen ? 'hero__chat--form' : ''}`}>
          {formOpen ? (
            <ChatQuestionnaire onBack={() => setFormOpen(false)} />
          ) : (
          <>
          <div className="hero__chat-header">
            <div className="chat-header__info">
              <div className="chat-header__avatar" aria-hidden="true">
                <i className="fas fa-robot"></i>
              </div>
              <div>
                <h2 className="chat-header__title">Элли</h2>
                <p className="chat-header__status">
                  {isLoading ? 'печатает...' : 'онлайн'}
                </p>
              </div>
            </div>
          </div>

          <div className="hero__chat-messages" ref={messagesContainerRef} role="log" aria-live="polite" aria-label="Сообщения чата">
            {messages.map((message) => {
              const isSuccess = message.text.includes('\u2705');
              const isError = message.text.includes('\u274C');
              const isStreaming = message.id === currentStreamingMessageId;
              const displayText = isStreaming ? currentStreamingMessage : message.text;
              
              return (
                <div key={message.id}>
                  <div className={`chat-message chat-message--${message.sender}`}>
                    <div className={`chat-message__bubble ${isSuccess ? 'chat-message__bubble--success' : ''} ${isError ? 'chat-message__bubble--error' : ''}`}>
                      {message.sender === 'assistant' ? (
                        <>
                          <ReactMarkdown
                            components={{
                              p: ({ children }) => <p className="markdown-paragraph">{children}</p>,
                              ul: ({ children }) => <ul className="markdown-list">{children}</ul>,
                              ol: ({ children }) => <ol className="markdown-list markdown-list--numbered">{children}</ol>,
                              li: ({ children }) => <li className="markdown-list-item">{children}</li>,
                              strong: ({ children }) => <strong className="markdown-strong">{children}</strong>,
                              em: ({ children }) => <em className="markdown-em">{children}</em>,
                              code: ({ children }) => <code className="markdown-code">{children}</code>,
                              h1: ({ children }) => <h1 className="markdown-h1">{children}</h1>,
                              h2: ({ children }) => <h2 className="markdown-h2">{children}</h2>,
                              h3: ({ children }) => <h3 className="markdown-h3">{children}</h3>,
                            }}
                          >
                            {displayText || (isStreaming ? '' : message.text)}
                          </ReactMarkdown>
                          {isStreaming && <span className="typing-cursor">|</span>}
                        </>
                      ) : (
                        message.text
                      )}
                    </div>
                  </div>
                  
                  {message.psychologistSuggestions && message.psychologistSuggestions.length > 0 && (
                    <div className="psychologist-suggestions">
                      <h3 className="suggestions-title">Рекомендуемые психологи:</h3>
                      {message.psychologistSuggestions.map((psychologist) => (
                        <div key={psychologist.psychologistId} className="psychologist-card">
                          <div className="psychologist-card__header">
                            <h4 className="psychologist-card__name">{psychologist.name}</h4>
                            <div className="psychologist-card__rating">
                              <i className="fas fa-star"></i>
                              <span>{psychologist.rating}</span>
                            </div>
                          </div>
                          <p className="psychologist-card__speciality">{psychologist.speciality}</p>
                          {psychologist.reason && (
                            <p className="psychologist-card__reason">{psychologist.reason}</p>
                          )}
                          <div className="psychologist-card__info">
                            <span>Опыт: {psychologist.experience} лет</span>
                            <span>Клиентов: {psychologist.numberOfClients}</span>
                          </div>
                          {psychologist.services.length > 0 && (
                            <div className="psychologist-card__services">
                              {psychologist.services.map((service) => (
                                <div key={service.serviceId} className="service-item">
                                  <span className="service-name">{service.serviceName}</span>
                                  <span className="service-price">{service.price} сом</span>
                                  <span className="service-duration">{service.durationMinutes} мин</span>
                                </div>
                              ))}
                            </div>
                          )}
                          <Link 
                            href={`/staff?psychologist=${psychologist.psychologistId}`}
                            className="psychologist-card__link"
                          >
                            Посмотреть профиль <i className="fas fa-arrow-right"></i>
                          </Link>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            
            {isLoading && !currentStreamingMessageId && (
              <div className="chat-message chat-message--assistant">
                <div className="chat-message__bubble">
                  <div className="typing-indicator">
                    <span></span>
                    <span></span>
                    <span></span>
                  </div>
                </div>
              </div>
            )}

            {pendingSurname && (
              <SurnameStep
                value={pendingSurname}
                disabled={isLoading}
                onChange={setPendingSurname}
                onSubmit={handleCreateBooking}
              />
            )}

            <div ref={messagesEndRef} />
          </div>

          <div className="hero__chat-input-container">
            {error && (
              <div className="chat-input-error" role="alert" aria-live="polite">
                <i className="fas fa-exclamation-circle"></i>
                <span>{error}</span>
              </div>
            )}
            <div className="hero__chat-input-wrapper">
              <textarea
                ref={inputRef}
                className={`hero__chat-input ${error ? 'hero__chat-input--error' : ''}`}
                value={inputText}
                onChange={(e) => {
                  setInputText(e.target.value);
                  if (error) setError(null);
                }}
                onKeyPress={handleKeyPress}
                placeholder="Опишите вашу ситуацию..."
                rows={2}
                disabled={isLoading}
                aria-label="Поле ввода сообщения"
                aria-describedby="chat-input-hint"
                aria-invalid={!!error}
                maxLength={1000}
              />
              <span id="chat-input-hint" className="sr-only">Введите ваше сообщение и нажмите Enter для отправки</span>
              <button
                className="hero__chat-send"
                onClick={handleSend}
                disabled={!inputText.trim() || isLoading}
                aria-label="Отправить сообщение"
                type="button"
              >
                <i className="fas fa-paper-plane" aria-hidden="true"></i>
              </button>
            </div>
            <div className="hero__chat-alt">
              <span className="hero__chat-alt-divider">или</span>
            </div>
            <button type="button" className="hero__chat-cta" onClick={() => setFormOpen(true)}>
              <span className="hero__chat-cta-icon">
                <i className="fas fa-clipboard-list" aria-hidden="true"></i>
              </span>
              <span className="hero__chat-cta-text">
                <span className="hero__chat-cta-title">Заполнить короткую анкету</span>
                <span className="hero__chat-cta-sub">≈2 минуты · подберём психолога под ваш запрос</span>
              </span>
              <span className="hero__chat-cta-arrow" aria-hidden="true">
                <i className="fas fa-arrow-right"></i>
              </span>
            </button>
          </div>
          </>
          )}
        </div>

        {/* Right - Visual */}
        <div className="hero__visual">
          <div className="hero__mascot-wrapper">
            <Image 
              src="/images/пушистик радость.webp" 
              alt="Элли" 
              width={525} 
              height={525} 
              className="hero__mascot-modern" 
              priority
            />
          </div>
          <div className="floating-elements">
            <div className="floating-card card-1">
              <div className="card-icon">💬</div>
              <span>Онлайн сессии</span>
            </div>
            <div className="floating-card card-2">
              <div className="card-icon">🔒</div>
              <span>Конфиденциально</span>
            </div>
            <div className="floating-card card-3">
              <div className="card-icon">⚡</div>
              <span>Быстрый подбор</span>
            </div>
          </div>
        </div>
      </div>

      {/* Stats bar */}
      <div className="hero__stats container">
        <div className="hero__stat">
          <div className="hero__stat-value">1200+</div>
          <div className="hero__stat-label">проведенных сессий</div>
        </div>
        <div className="hero__stat">
          <div className="hero__stat-value">4.9/5</div>
          <div className="hero__stat-label">средняя оценка</div>
        </div>
        <div className="hero__stat">
          <div className="hero__stat-value">11+</div>
          <div className="hero__stat-label">направлений работы</div>
        </div>
        <div className="hero__stat">
          <div className="hero__stat-value">от 1500 с</div>
          <div className="hero__stat-label">за сессию</div>
        </div>
      </div>

      {/* Social */}
      <div className="hero__social container">
        <a href="https://www.instagram.com/legko.psychology" title="Мы в Instagram" target="_blank" rel="noopener noreferrer">
          <i className="fab fa-instagram"></i>
          <span>Instagram</span>
        </a>
      </div>
    </section>
  );
};

export default Hero;
